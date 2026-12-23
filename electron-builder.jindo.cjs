const { build: { publish, ...common } } = require('./package.json');
const RELEASE_FEED = 'https://github.com/dla6154-dev/Schedule-share-Jindo/releases/download/jindo-stable/';
const feedUrl = process.env.JINDO_UPDATE_FEED_URL?.trim()
    || (process.env.JINDO_ENABLE_UPDATES === '1' ? RELEASE_FEED : '');
let jindoPublish = null;
if (feedUrl) {
    const url = new URL(feedUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname === '/') {
        throw new Error('JINDO_UPDATE_FEED_URL must be a dedicated HTTPS directory URL.');
    }
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    jindoPublish = { provider: 'generic', url: url.href, channel: 'jindo' };
}

module.exports = {
    ...common,
    appId: 'com.yourcompany.taskplatform.jindo',
    productName: '진도센터 업무공유',
    executableName: 'TaskPlatform-Jindo',
    artifactName: 'task-platform-jindo-setup-${version}.${ext}',
    directories: { output: 'dist/jindo' },
    extraMetadata: {
        name: 'task-sharing-platform-jindo',
        version: '1.8.2',
        jindoEdition: true,
        jindoAutoUpdates: Boolean(jindoPublish)
    },
    files: [...common.files, 'assets/jindo-icon.png'],
    win: { ...common.win, icon: 'assets/jindo-icon.png' },
    publish: jindoPublish,
    generateUpdatesFilesForAllChannels: false
};
