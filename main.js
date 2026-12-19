const { app, BrowserWindow, screen, Menu, ipcMain, Notification, safeStorage } = require('electron');
const path = require('path');
const { autoUpdater } = require('electron-updater');
app.commandLine.appendSwitch('force-color-profile', 'srgb');
const crypto = require('crypto');
const fs = require('fs-extra'); // 설정 파일 처리를 위해 사용
const PACKAGE_METADATA = require('./package.json');
const JINDO_EDITION = PACKAGE_METADATA.jindoEdition === true;
const APP_UPDATES_ENABLED = !JINDO_EDITION || PACKAGE_METADATA.jindoAutoUpdates === true;
const JINDO_SERVER_ID = 'jindo-center-f9754e40-dce2-40ca-bab4-1bdb9212ae2c';
const JINDO_APP_ID = 'com.yourcompany.taskplatform.jindo';
if (JINDO_EDITION) {
    app.setPath('userData', path.join(app.getPath('appData'), 'task-sharing-platform-jindo'));
}

// 설정 파일 경로 정의
const USER_DATA_PATH = app.getPath('userData');
const SERVER_SETTINGS_PATH = path.join(USER_DATA_PATH, 'server_settings.json'); // 마지막 사용 ID 저장
const TEAM_LIST_PATH = path.join(USER_DATA_PATH, 'team_list.json'); // 팀 목록 저장
const ADMIN_SETTINGS_PATH = path.join(USER_DATA_PATH, 'admin_settings.json'); // 관리자 비밀번호 저장
const JINDO_AUTH_PATH = path.join(USER_DATA_PATH, 'jindo-auth.bin');

// 기본 팀 목록 (설정 파일이 없을 경우 사용)
const INITIAL_TEAM_SERVERS = [
    { label: '팀 A (기본 서버)', appId: 'team-a-default' },
    { label: '팀 B (마케팅팀)', appId: 'team-b-marketing' },
    { label: '팀 C (개발팀)', appId: 'team-c-dev' },
    { label: '팀 D (영업팀)', appId: 'team-d-sales' },
];

let TEAM_SERVERS = []; // 로드된 팀 목록을 저장할 변수
let DEFAULT_APP_ID = INITIAL_TEAM_SERVERS[0].appId; // 초기 기본 ID
let CURRENT_APP_ID = DEFAULT_APP_ID; // 현재 선택된 서버 ID (라디오 표시용)
let ADMIN_SETTINGS = { passwordSalt: '', passwordHash: '' };
let MAIN_WINDOW = null;
const MAXIMIZED_CHILD_WINDOW_NAMES = new Set([
    'tomorrow-forecast',
    'holiday-work-admin',
    'pre-departure-check-jindo',
    'pre-departure-check-namgang',
    'electronic-drone-form',
]);


// ===============================================================
// 0.1 서버 목록 및 ID 저장/로드 헬퍼 함수
// ===============================================================

// 팀 목록 로드 (앱 시작 시 호출)
async function loadTeamList() {
    try {
        if (await fs.pathExists(TEAM_LIST_PATH)) {
            TEAM_SERVERS = await fs.readJson(TEAM_LIST_PATH);
        } else {
            // 파일이 없으면 기본 목록을 사용하고 저장
            TEAM_SERVERS = INITIAL_TEAM_SERVERS;
            await fs.writeJson(TEAM_LIST_PATH, TEAM_SERVERS, { spaces: 2 });
        }
        let changed = false;
        TEAM_SERVERS = TEAM_SERVERS.map((server) => {
            const normalized = normalizeTeamServer(server);
            if (JSON.stringify(normalized) !== JSON.stringify(server)) {
                changed = true;
            }
            return normalized;
        });
        if (changed) {
            await fs.writeJson(TEAM_LIST_PATH, TEAM_SERVERS, { spaces: 2 });
        }

    } catch (e) {
        console.error('팀 목록 로드 중 오류 발생:', e);
        TEAM_SERVERS = INITIAL_TEAM_SERVERS; // 오류 시 기본값 사용
    }
}

// 마지막 사용 서버 ID 로드
async function loadLastServerId() {
    try {
        if (await fs.pathExists(SERVER_SETTINGS_PATH)) {
            const settings = await fs.readJson(SERVER_SETTINGS_PATH);
            if (settings && settings.lastAppId) {
                // 마지막으로 사용한 ID가 현재 팀 목록에 있는지 확인
                const isValidId = TEAM_SERVERS.some(team => team.appId === settings.lastAppId);
                if (isValidId) {
                    DEFAULT_APP_ID = settings.lastAppId; 
                }
            }
        }
    } catch (e) {
        console.error('설정 파일 로드 중 오류 발생:', e);
    }
    return DEFAULT_APP_ID;
}

// 서버 ID 저장
async function saveServerId(appId) {
    try {
        await fs.writeJson(SERVER_SETTINGS_PATH, { lastAppId: appId });
        console.log(`서버 ID 저장됨: ${appId}`);
    } catch (e) {
        console.error('설정 파일 저장 중 오류 발생:', e);
    }
}

function getServerById(appId) {
    return TEAM_SERVERS.find(team => team.appId === appId) || null;
}

function broadcastTeamListUpdate(teams) {
    const payload = Array.isArray(teams) ? teams : [];
    BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
            win.webContents.send('team-list-updated', payload);
        }
    });
}

function isServerPasswordSet(server) {
    return Boolean(server && server.passwordHash && server.passwordSalt);
}

function normalizeTeamServer(server) {
    const normalized = { ...server };
    if (typeof normalized.allowNoPassword !== 'boolean') {
        normalized.allowNoPassword = !isServerPasswordSet(normalized);
    }
    if (isServerPasswordSet(normalized)) {
        normalized.allowNoPassword = false;
    }
    if (normalized.allowNoPassword) {
        normalized.passwordSalt = '';
        normalized.passwordHash = '';
    }
    return normalized;
}

function hashPassword(password, salt) {
    return crypto.pbkdf2Sync(String(password), salt, 100000, 32, 'sha256').toString('hex');
}

async function loadAdminSettings() {
    try {
        if (await fs.pathExists(ADMIN_SETTINGS_PATH)) {
            const settings = await fs.readJson(ADMIN_SETTINGS_PATH);
            ADMIN_SETTINGS = settings || { passwordSalt: '', passwordHash: '' };
        } else {
            ADMIN_SETTINGS = { passwordSalt: '', passwordHash: '' };
        }
    } catch (e) {
        console.error('관리자 설정 로드 중 오류 발생:', e);
        ADMIN_SETTINGS = { passwordSalt: '', passwordHash: '' };
    }
}

function isAdminPasswordSet() {
    return Boolean(ADMIN_SETTINGS && ADMIN_SETTINGS.passwordSalt && ADMIN_SETTINGS.passwordHash);
}

async function setAdminPassword(newPassword) {
    if (!newPassword) {
        return { ok: false, error: '관리자 비밀번호를 입력해주세요.' };
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(newPassword, salt);
    ADMIN_SETTINGS = { passwordSalt: salt, passwordHash: hash };
    try {
        await fs.writeJson(ADMIN_SETTINGS_PATH, ADMIN_SETTINGS, { spaces: 2 });
    } catch (e) {
        console.error('관리자 비밀번호 저장 중 오류 발생:', e);
        return { ok: false, error: '관리자 비밀번호 저장에 실패했습니다.' };
    }
    return { ok: true };
}

function verifyAdminPassword(password) {
    if (!isAdminPasswordSet()) {
        return { ok: false, code: 'NO_ADMIN_PASSWORD', error: '관리자 비밀번호가 설정되어 있지 않습니다.' };
    }
    if (!password) {
        return { ok: false, code: 'EMPTY_PASSWORD', error: '관리자 비밀번호를 입력해주세요.' };
    }
    const candidate = hashPassword(password, ADMIN_SETTINGS.passwordSalt);
    if (candidate !== ADMIN_SETTINGS.passwordHash) {
        return { ok: false, code: 'INVALID_PASSWORD', error: '관리자 비밀번호가 일치하지 않습니다.' };
    }
    return { ok: true };
}

function verifyServerPassword(server, password) {
    if (!server) {
        return { ok: false, error: '서버를 찾을 수 없습니다.' };
    }
    if (server.allowNoPassword) {
        return { ok: true };
    }
    if (!isServerPasswordSet(server)) {
        return { ok: false, error: '비밀번호가 설정되어 있지 않습니다.' };
    }
    const candidate = hashPassword(password, server.passwordSalt);
    if (candidate !== server.passwordHash) {
        return { ok: false, error: '비밀번호가 일치하지 않습니다.' };
    }
    return { ok: true };
}

function jindoPasswordRevision(server) {
    if (!server || !isServerPasswordSet(server)) return null;
    return crypto.createHash('sha256')
        .update(JSON.stringify([server.appId, server.passwordSalt, server.passwordHash]))
        .digest('hex');
}

async function hasRememberedJindoAccess(revision) {
    if (!revision || !safeStorage.isEncryptionAvailable()) return false;
    try {
        return safeStorage.decryptString(await fs.readFile(JINDO_AUTH_PATH)) === revision;
    } catch {
        return false;
    }
}

async function updateServerPassword(appId, currentPassword, newPassword, allowNoPassword) {
    const server = getServerById(appId);
    if (!server) {
        return { ok: false, error: '서버를 찾을 수 없습니다.' };
    }

    if (isServerPasswordSet(server)) {
        const verify = verifyServerPassword(server, currentPassword);
        if (!verify.ok) {
            return verify;
        }
    } else if (currentPassword) {
        return { ok: false, error: '현재 비밀번호가 설정되어 있지 않습니다. 빈 값으로 시도해주세요.' };
    }

    if (allowNoPassword) {
        server.allowNoPassword = true;
        server.passwordSalt = '';
        server.passwordHash = '';
        try {
            await fs.writeJson(TEAM_LIST_PATH, TEAM_SERVERS, { spaces: 2 });
        } catch (e) {
            console.error('서버 비밀번호 저장 중 오류 발생:', e);
            return { ok: false, error: '서버 비밀번호 저장에 실패했습니다.' };
        }
        return { ok: true };
    }

    if (!newPassword) {
        return { ok: false, error: '새 비밀번호를 입력해주세요.' };
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(newPassword, salt);
    server.passwordSalt = salt;
    server.passwordHash = hash;
    server.allowNoPassword = false;

    try {
        await fs.writeJson(TEAM_LIST_PATH, TEAM_SERVERS, { spaces: 2 });
    } catch (e) {
        console.error('서버 비밀번호 저장 중 오류 발생:', e);
        return { ok: false, error: '서버 비밀번호 저장에 실패했습니다.' };
    }

    return { ok: true };
}

function requestServerSwitch(appId, windowRef) {
    if (JINDO_EDITION && appId !== JINDO_SERVER_ID) return;
    const server = getServerById(appId);
    if (!windowRef || !server) return;
    if (server.allowNoPassword) {
        applyServerSwitch(appId, windowRef);
        return;
    }
    windowRef.webContents.send('request-server-switch', {
        appId: server.appId,
        label: server.label || server.appId
    });
}

function applyServerSwitch(appId, windowRef) {
    if (JINDO_EDITION && appId !== JINDO_SERVER_ID) return;
    const server = getServerById(appId);
    if (!server) return;
    CURRENT_APP_ID = appId;
    if (windowRef) {
        windowRef.webContents.send('set-server-id', appId);
    }
    saveServerId(appId);
    createApplicationMenu(CURRENT_APP_ID);
}

// ===============================================================
// 0.2 자동 시작 상태 확인 함수 (메뉴 체크박스용)
// ===============================================================
function getAutoStartStatus() {
    if (app.isPackaged) {
        return app.getLoginItemSettings().openAtLogin;
    }
    return false; 
}


// ===============================================================
// 0.3 서버 목록 편집기 창 생성 (새 파일 로드)
// ===============================================================

function createServerEditorWindow() {
    let editorWindow = new BrowserWindow({
        width: 700,
        height: 600,
        title: '서버 목록 편집',
        webPreferences: {
            nodeIntegration: true, 
            contextIsolation: false, 
        }
    });
    
    // server_editor.html 파일을 로드합니다.
    editorWindow.loadFile(path.join(__dirname, 'server_editor.html'));

    editorWindow.setMenuBarVisibility(false);
}

// IPC 리스너 설정 (편집기 창과 통신 및 알림 처리)
function setupIpcListeners() {
    ipcMain.on('get-jindo-edition', (event) => { event.returnValue = JINDO_EDITION; });
    ipcMain.on('request-team-list', (event) => {
        // 현재 로드된 팀 목록을 편집기 창으로 보냅니다.
        event.reply('response-team-list', TEAM_SERVERS);
    });

    ipcMain.on('save-team-list', async (event, payload) => {
        if (JINDO_EDITION) return;
        try {
            const incomingTeams = payload && Array.isArray(payload.teams) ? payload.teams : [];
            const adminPassword = payload && typeof payload.adminPassword === 'string'
                ? payload.adminPassword
                : '';

            const normalized = incomingTeams.map(normalizeTeamServer);
            const incomingIds = new Set(normalized.map((team) => team.appId));
            const removedTeams = TEAM_SERVERS.filter((team) => !incomingIds.has(team.appId));
            if (removedTeams.length > 0) {
                const verify = verifyAdminPassword(adminPassword);
                if (!verify.ok) {
                    event.reply('save-error', verify.error);
                    return;
                }
            }

            // 팀 목록 파일에 저장
            await fs.writeJson(TEAM_LIST_PATH, normalized, { spaces: 2 });
            TEAM_SERVERS = normalized;

            if (!TEAM_SERVERS.some(team => team.appId === CURRENT_APP_ID)) {
                const fallbackId = TEAM_SERVERS[0]?.appId || DEFAULT_APP_ID;
                CURRENT_APP_ID = fallbackId;
                saveServerId(fallbackId);
                if (MAIN_WINDOW) {
                    MAIN_WINDOW.webContents.send('set-server-id', fallbackId);
                }
            }

            createApplicationMenu(CURRENT_APP_ID);
            broadcastTeamListUpdate(TEAM_SERVERS);
            if (MAIN_WINDOW) {
                MAIN_WINDOW.webContents.send('publish-team-list', TEAM_SERVERS);
            }

            // 성공 메시지 전송 및 편집기 창 닫기
            event.reply('save-success-close');
        } catch (e) {
            console.error('팀 목록 저장 중 오류 발생:', e);
            event.reply('save-error', '팀 목록 저장 중 오류가 발생했습니다.');
        }
    });

    ipcMain.on('get-app-version', (event) => {
        event.returnValue = app.getVersion();
    });

    ipcMain.on('window-minimize', (event) => {
        const windowRef = BrowserWindow.fromWebContents(event.sender) || MAIN_WINDOW;
        if (windowRef && !windowRef.isDestroyed()) {
            windowRef.minimize();
        }
    });

    ipcMain.on('window-close', (event) => {
        const windowRef = BrowserWindow.fromWebContents(event.sender) || MAIN_WINDOW;
        if (windowRef && !windowRef.isDestroyed()) {
            windowRef.close();
        }
    });
    // 관측지점 패널 창 열기/닫기
    ipcMain.handle('weather-panel-set', (_event, { open }) => setWeatherPanelOpen(Boolean(open)));
    ipcMain.on('weather-panel-close', () => { setWeatherPanelOpen(false); });
    ipcMain.on('install-update-now', () => {
        if (!APP_UPDATES_ENABLED || !app.isPackaged) return;
        autoUpdater.quitAndInstall();
    });

    ipcMain.handle('get-team-list', () => TEAM_SERVERS);
    ipcMain.handle('verify-admin-password', (_event, { password }) => {
        return verifyAdminPassword(password);
    });
    ipcMain.handle('set-admin-password', async (_event, { password }) => {
        if (isAdminPasswordSet()) {
            return { ok: false, error: '관리자 비밀번호가 이미 설정되어 있습니다.' };
        }
        return await setAdminPassword(password);
    });

    ipcMain.handle('verify-server-password', (_event, { appId, password }) => {
        const server = getServerById(appId);
        return verifyServerPassword(server, password);
    });

    ipcMain.handle('confirm-server-switch', async (event, { appId, password }) => {
        if (JINDO_EDITION && appId !== JINDO_SERVER_ID) return { ok: false };
        const server = getServerById(appId);
        const revision = JINDO_EDITION ? jindoPasswordRevision(server) : null;
        if (JINDO_EDITION && !revision) return { ok: false, error: '일반 업무 공유 플랫폼에서 진도센터 비밀번호를 먼저 설정해주세요.' };
        const verify = verifyServerPassword(server, password);
        if (!verify.ok) return verify;
        const windowRef = BrowserWindow.fromWebContents(event.sender) || MAIN_WINDOW;
        if (JINDO_EDITION) {
            try {
                if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption unavailable');
                await fs.outputFile(JINDO_AUTH_PATH, safeStorage.encryptString(revision));
            } catch {
                return { ok: false, error: '이 PC에 인증 정보를 저장할 수 없습니다.' };
            }
        }
        applyServerSwitch(appId, windowRef);
        return { ok: true };
    });

    ipcMain.handle('update-server-password', async (_event, { appId, currentPassword, newPassword, allowNoPassword }) => {
        if (JINDO_EDITION) return { ok: false };
        return updateServerPassword(appId, currentPassword, newPassword, allowNoPassword);
    });

    ipcMain.handle('sync-team-list', async (_event, { teams }) => {
        const normalized = Array.isArray(teams)
            ? teams.map(normalizeTeamServer)
            : [];
        if (JINDO_EDITION) {
            TEAM_SERVERS = normalized.filter(team => team.appId === JINDO_SERVER_ID);
            const win = BrowserWindow.fromWebContents(_event.sender);
            const server = TEAM_SERVERS[0];
            const revision = jindoPasswordRevision(server);
            if (CURRENT_APP_ID === JINDO_SERVER_ID) {
                win?.webContents.send('set-server-id', JINDO_SERVER_ID);
            } else if (await hasRememberedJindoAccess(revision)) {
                applyServerSwitch(JINDO_SERVER_ID, win);
            } else {
                win?.webContents.send('request-server-switch', {
                    appId: JINDO_SERVER_ID,
                    label: '진도센터',
                    passwordSetupRequired: !revision
                });
            }
            return { ok: true };
        }
        TEAM_SERVERS = normalized;
        try {
            await fs.writeJson(TEAM_LIST_PATH, TEAM_SERVERS, { spaces: 2 });
        } catch (e) {
            console.error('팀 목록 동기화 중 오류 발생:', e);
        }
        createApplicationMenu(CURRENT_APP_ID);
        broadcastTeamListUpdate(TEAM_SERVERS);
        return { ok: true };
    });

    ipcMain.on('show-notification', (event, { title, body }) => {
        if (Notification.isSupported()) {
            new Notification({
                title: title,
                body: body,
                silent: false, // 소리 있음
            }).show();
        }
    });
}


// ===============================================================
// 0. 메뉴 바 정의 (Server, View 등 표준 메뉴)
// ===============================================================

function createApplicationMenu(currentAppId) {
    const isMac = process.platform === 'darwin';

    // [Server] 메뉴 템플릿 생성
    const serverMenu = {
        label: '서버 (Server)',
        submenu: TEAM_SERVERS.map(server => ({
            label: server.label,
            type: 'radio',
            // 현재 로드된 ID와 일치하는지 확인
            checked: server.appId === currentAppId, 
            click: () => {
                const focusedWindow = BrowserWindow.getFocusedWindow();
                if (server.appId === CURRENT_APP_ID) {
                    Menu.sendActionToFirstResponder('hide');
                    return;
                }
                if (focusedWindow) {
                    requestServerSwitch(server.appId, focusedWindow);
                }
                createApplicationMenu(CURRENT_APP_ID);
                Menu.sendActionToFirstResponder('hide');
            }
        }))
    };
    
    const template = [
        // (Mac 메뉴는 생략)
        ...(isMac ? [{
            label: app.name,
            submenu: [
                { role: 'about', label: '업무 공유 플랫폼 정보' },
                { type: 'separator' },
                { role: 'quit', label: '앱 종료' }
            ]
        }] : []),
        
        // [Server] 메뉴 추가 (Edit 대신)
        ...(JINDO_EDITION ? [] : [serverMenu]),

        // [View] 메뉴 (개발자 도구 등)
        {
            label: '보기 (View)',
            submenu: [
                { role: 'reload', label: '새로고침' },
                { type: 'separator' },
                {
                    label: '개발자 도구 (Dev Tools)',
                    accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I',
                    click(item, focusedWindow) {
                        if (focusedWindow) focusedWindow.webContents.toggleDevTools();
                    }
                }
            ]
        },
        // [Help] 메뉴 추가
        { role: 'help', submenu: [{ label: 'Electron 정보' }] }
    ];

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
}


// ===============================================================
// 1. 자동 실행 설정 함수
// ===============================================================

function setAutoStart() {
    const isDevelopment = process.env.NODE_ENV !== 'production';

    if (!isDevelopment) {
        const appName = app.getName(); 
        app.setLoginItemSettings({
            openAtLogin: true, 
            path: process.execPath, 
            args: [], 
        });
        console.log(`${appName}의 자동 실행 설정 완료.`);
    }
}

// ===============================================================
// 2. 메인 창 생성 함수 (일반 창 스타일 및 IPC 활성화)
// ===============================================================

// ===============================================================
// 1.1 Auto Update (GitHub Releases)
// ===============================================================
function setupAutoUpdater(mainWindow) {
    if (!app.isPackaged) {
        console.log('Auto update skipped in development mode.');
        return;
    }

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    const sendUpdateEvent = (channel, payload) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send(channel, payload);
    };


    autoUpdater.on('error', (err) => {
        console.error('Auto update error:', err);
    });

    autoUpdater.on('update-available', () => {
        sendUpdateEvent('update-download-start');
    });

    autoUpdater.on('update-not-available', () => {
        console.log('No updates available.');
    });

    autoUpdater.on('download-progress', (progress) => {
        sendUpdateEvent('update-download-progress', {
            percent: progress.percent,
            bytesPerSecond: progress.bytesPerSecond,
            transferred: progress.transferred,
            total: progress.total
        });
    });

    autoUpdater.on('update-downloaded', () => {
        sendUpdateEvent('update-download-complete');
    });

    autoUpdater.checkForUpdates().catch(error => {
        console.error('Update check failed:', error);
    });
}

// ===============================================================
// 1.2 관측지점 패널 창: 앱 창 뒤에서 왼쪽으로 미끄러져 나오는 별도 창
//     (앱 창은 크기·위치를 바꾸지 않고, 패널 창은 이동만 하므로 떨림이 없다)
// ===============================================================
const WEATHER_PANEL_WIDTH = 600;
const weatherPanel = { win: null, open: false, timer: null, ready: null, restoreTimer: null };

function getWeatherPanelWindow() {
    if (weatherPanel.win && !weatherPanel.win.isDestroyed()) return weatherPanel.win;
    const base = MAIN_WINDOW.getBounds();
    const win = new BrowserWindow({
        width: WEATHER_PANEL_WIDTH,
        height: base.height,
        x: base.x,
        y: base.y,
        frame: false,
        show: false,
        skipTaskbar: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        title: '관측지점 정보',
        backgroundColor: '#f7f3e9',
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        }
    });
    win.setMenu(null);
    weatherPanel.ready = new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    win.loadFile(path.join(__dirname, 'index.html'), { query: { weatherPanel: '1' } });
    win.on('closed', () => {
        weatherPanel.win = null;
        weatherPanel.open = false;
        notifyWeatherPanelState();
    });
    weatherPanel.win = win;
    return win;
}

function weatherPanelPositions() {
    const base = MAIN_WINDOW.getBounds();
    const { workArea } = screen.getDisplayMatching(base);
    // 숨김 위치: 앱 창 바로 뒤(앱 창 폭 안쪽), 열림 위치: 앱 창 왼쪽 바깥
    const hiddenX = base.x + Math.max(0, base.width - WEATHER_PANEL_WIDTH);
    const openX = Math.max(workArea.x, base.x - WEATHER_PANEL_WIDTH);
    return { hiddenX, openX, y: base.y, height: base.height };
}

function notifyWeatherPanelState() {
    if (MAIN_WINDOW && !MAIN_WINDOW.isDestroyed()) {
        MAIN_WINDOW.webContents.send('weather-panel-state', weatherPanel.open);
    }
}

function slideWeatherPanel(win, fromX, toX, y, duration = 300) {
    if (weatherPanel.timer) clearInterval(weatherPanel.timer);
    return new Promise((resolve) => {
        const startedAt = Date.now();
        const ease = (t) => 1 - Math.pow(1 - t, 3);
        weatherPanel.timer = setInterval(() => {
            if (win.isDestroyed()) {
                clearInterval(weatherPanel.timer);
                weatherPanel.timer = null;
                resolve(false);
                return;
            }
            const t = Math.min(1, (Date.now() - startedAt) / duration);
            win.setPosition(Math.round(fromX + (toX - fromX) * ease(t)), y);
            if (t >= 1) {
                clearInterval(weatherPanel.timer);
                weatherPanel.timer = null;
                resolve(true);
            }
        }, 1000 / 60);
    });
}

async function setWeatherPanelOpen(open) {
    if (!MAIN_WINDOW || MAIN_WINDOW.isDestroyed()) return { ok: false };
    const win = getWeatherPanelWindow();
    await weatherPanel.ready;
    weatherPanel.open = open;
    notifyWeatherPanelState();
    const pos = weatherPanelPositions();
    if (weatherPanel.timer) {
        clearInterval(weatherPanel.timer);
        weatherPanel.timer = null;
    }
    if (open) {
        if (MAIN_WINDOW.isMinimized()) return { ok: true };
        if (win.isMinimized()) win.restore();
        win.setBounds({ x: pos.openX, y: pos.y, width: WEATHER_PANEL_WIDTH, height: pos.height });
        win.showInactive();
        win.moveTop();
        win.webContents.send('weather-panel-shown');
        return { ok: true };
    }
    win.hide();
    return { ok: true };
}

function attachWeatherPanelToMainWindow(mainWindow) {
    const follow = () => {
        const win = weatherPanel.win;
        if (!win || win.isDestroyed() || !weatherPanel.open || weatherPanel.timer) return;
        const pos = weatherPanelPositions();
        win.setBounds({ x: pos.openX, y: pos.y, width: WEATHER_PANEL_WIDTH, height: pos.height });
    };
    mainWindow.on('move', follow);
    mainWindow.on('resize', follow);
    mainWindow.on('minimize', () => {
        if (weatherPanel.restoreTimer) {
            clearTimeout(weatherPanel.restoreTimer);
            weatherPanel.restoreTimer = null;
        }
        if (weatherPanel.win && !weatherPanel.win.isDestroyed()) weatherPanel.win.hide();
    });
    mainWindow.on('restore', () => {
        if (!weatherPanel.open) return;
        // Windows 복원 중에는 보조 창의 show가 무시될 수 있어, 복원이 끝난 뒤 열기 과정을 다시 실행한다.
        weatherPanel.restoreTimer = setTimeout(() => {
            weatherPanel.restoreTimer = null;
            if (!mainWindow.isDestroyed() && !mainWindow.isMinimized() && weatherPanel.open) {
                setWeatherPanelOpen(true).catch(() => null);
            }
        }, 120);
    });
    // 앱 창을 클릭해 앞으로 가져오면 패널도 함께 앞으로
    mainWindow.on('focus', () => {
        const win = weatherPanel.win;
        if (!win || win.isDestroyed() || !weatherPanel.open || mainWindow.isMinimized()) return;
        follow();
        if (!win.isVisible()) {
            win.showInactive();
            win.webContents.send('weather-panel-shown');
        }
        win.moveTop();
    });
    mainWindow.on('closed', () => {
        if (weatherPanel.win && !weatherPanel.win.isDestroyed()) weatherPanel.win.destroy();
    });
}

function createWindow(initialAppId) {
    const primaryDisplay = screen.getPrimaryDisplay();
    const { width, height } = primaryDisplay.workAreaSize;

    const WIDGET_WIDTH = 608;
    const WIDGET_HEIGHT = 1020;
    
    const xPos = width - WIDGET_WIDTH - 20; 
    const yPos = 20; 

    const SHOW_SYSTEM_FRAME = false; 

    const mainWindow = new BrowserWindow({
        width: WIDGET_WIDTH, 
        height: WIDGET_HEIGHT, 
        minWidth: 350,
        minHeight: 500,
        x: xPos, 
        y: yPos, 
        title: JINDO_EDITION ? '진도센터 업무공유' : '업무 공유 플랫폼',
        ...(JINDO_EDITION ? { icon: path.join(__dirname, 'assets', 'jindo-icon.png') } : {}),
        
        // 창 고정 기능 제거
        frame: SHOW_SYSTEM_FRAME, 
        transparent: false, 
        resizable: true, 
        alwaysOnTop: false, 

        webPreferences: {
            nodeIntegration: true, 
            contextIsolation: false, 
        }
    });

    MAIN_WINDOW = mainWindow;
    attachWeatherPanelToMainWindow(mainWindow);

    // ready-to-show 이벤트
    mainWindow.on('ready-to-show', () => {
        mainWindow.show();
        // 렌더러에게 초기 서버 ID를 전달하여 데이터 로드를 시작
        mainWindow.webContents.send('set-server-id', initialAppId); 
    });


    mainWindow.loadFile(path.join(__dirname, 'index.html'));

    if (process.env.NODE_ENV === 'development') {
        mainWindow.webContents.openDevTools();
    }

    mainWindow.webContents.setWindowOpenHandler(() => ({
        action: 'allow',
        overrideBrowserWindowOptions: {
            width: 1000,
            height: 900,
            resizable: true,
            autoHideMenuBar: true,
            webPreferences: {
                nodeIntegration: true,
                contextIsolation: false,
            }
        }
    }));

    mainWindow.webContents.on('did-create-window', (childWindow, details) => {
        childWindow.setMenu(null);
        childWindow.setMenuBarVisibility(false);
        childWindow.setAutoHideMenuBar(true);
        if (details && MAXIMIZED_CHILD_WINDOW_NAMES.has(details.frameName)) {
            childWindow.maximize();
            childWindow.show();
        }
    });
    
    // 3. 우클릭 메뉴 (Context Menu) 추가
    const buildServerSwitchMenu = () => TEAM_SERVERS.map(server => ({
        label: server.label,
        type: 'radio',
        checked: server.appId === CURRENT_APP_ID, 
        click: () => {
            if (server.appId === CURRENT_APP_ID) return;
            requestServerSwitch(server.appId, mainWindow);
        }
    }));

    mainWindow.webContents.on('context-menu', (event, params) => {
        const currentMenu = Menu.buildFromTemplate([
            ...(JINDO_EDITION ? [] : [{ label: '--- 서버 전환 ---', enabled: false },
            ...buildServerSwitchMenu(),
            { type: 'separator' },
            
            { label: '서버 목록 편집 (Edit)', click: createServerEditorWindow }, 
            { type: 'separator' }]),

            { label: '--- 설정 ---', enabled: false },
            { 
                label: '시작 프로그램에 등록',
                type: 'checkbox',
                checked: getAutoStartStatus(),
                click: (menuItem) => {
                    const newSetting = menuItem.checked;
                    app.setLoginItemSettings({ openAtLogin: newSetting });
                    console.log(`시작 프로그램 등록 상태: ${newSetting}`);
                }
            },
            { type: 'separator' },
            
            { label: '새로고침 (Reload)', role: 'reload' },
            { label: '개발자 도구 (Dev Tools)', role: 'toggleDevTools' },
            { type: 'separator' },
            { label: '앱 종료 (Quit)', role: 'quit' }
        ]);
        currentMenu.popup(mainWindow, params.x, params.y);
    });

    return mainWindow;
}

// ===============================================================
// 3. 앱 라이프사이클 (시동 걸기)
// ===============================================================

// Electron 앱이 시작할 준비가 되면 실행합니다.
app.whenReady().then(async () => {
    // Windows에서 토스트 알림을 정상적으로 띄우려면 AppUserModelId 설정이 필요합니다.
    if (process.platform === 'win32') {
        app.setAppUserModelId(JINDO_EDITION ? JINDO_APP_ID : app.getName());
    }

    await loadAdminSettings();

    // IPC 리스너를 먼저 설정합니다.
    setupIpcListeners(); 
    
    // 팀 목록과 마지막 사용 서버 ID를 로드합니다.
    if (!JINDO_EDITION) await loadTeamList();
    const initialAppId = JINDO_EDITION ? null : await loadLastServerId();
    CURRENT_APP_ID = initialAppId;
    
    // 앱의 메뉴(Alt 키로 접근하는 메뉴바)를 설정
    createApplicationMenu(initialAppId); 
    
    // 메인 창 생성
    const mainWindow = createWindow(initialAppId); 
    if (APP_UPDATES_ENABLED) setupAutoUpdater(mainWindow);
    
    // 자동 실행 설정 (앱 설치 시 최초 1회만 실행되도록 main.js에 구현되어 있음)
    if (!JINDO_EDITION) setAutoStart();
});

// 모든 창이 닫히면 앱을 종료합니다. (macOS 제외)
app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit(); // macOS가 아니면 종료
});
