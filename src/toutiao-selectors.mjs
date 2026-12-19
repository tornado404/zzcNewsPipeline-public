export const TOUTIAO_BASE_URL = (
  process.env.TOUTIAO_BASE_URL || "https://mp.toutiao.com"
).replace(/\/+$/, "");

export const URLS = {
  login: TOUTIAO_BASE_URL + "/auth/page/login",
  home: TOUTIAO_BASE_URL + "/profile_v4/index",
  publish: TOUTIAO_BASE_URL + "/profile_v4/graphic/publish",
  articles: TOUTIAO_BASE_URL + "/profile_v4/manage/content/all",
};

export const SELECTORS = {
  accountName: [
    ".auth-avator-name",
    ".auth-avatar-name",
    'a[href*="toutiao.com/c/user"]',
    '[class*="avatar-name"]',
    '[class*="user-name"]',
  ],
  loginWall: [
    'input[placeholder*="手机号"]',
    'input[placeholder*="密码"]',
    "text=扫码登录",
    "text=密码登录",
  ],
  titleInput: ['textarea[placeholder*="标题"]', 'input[placeholder*="标题"]'],
  editor: [
    ".ProseMirror",
    '[contenteditable="true"]',
    ".byte-editor",
    'div[placeholder*="正文"]',
  ],
  coverWrap: [".article-cover-images-wrap"],
  coverSelectBtn: [
    ".article-cover-add",
    ".article-cover-images-wrap .article-cover-images > div > div > div > div",
  ],
  coverApplied: [".article-cover-images-wrap img", ".article-cover-images img"],
  fileInput: [
    '.byte-drawer input[type="file"]',
    '.article-cover-images-wrap input[type="file"]',
    'input[type="file"][accept*="image"]',
  ],
  publishBtn: [
    "button.publish-btn-last",
    "text=预览并发布",
  ],
  confirmBtn: [
    ".byte-modal button.byte-btn-primary",
    '[class*="modal"] button[class*="primary"]',
    "text=确认发布",
    "text=确认并发布",
  ],
};
