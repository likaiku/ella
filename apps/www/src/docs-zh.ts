import { DOCS_NAV, DOCS_PAGES, docsPath } from "./docs";

export const ZH_DOCS_PATH = "/zh/docs/";

/** Slugs whose Chinese source exists under `docs/zh-CN/` and is served on this site. */
export const ZH_TRANSLATED_SLUGS: readonly string[] = [
  "getting-started",
  "troubleshooting",
  "bots-and-chats",
  "import-an-agent",
  "self-host",
];

const translated = new Set(ZH_TRANSLATED_SLUGS);

export function isDocsTranslated(slug: string): boolean {
  return translated.has(slug);
}

/** Where a Chinese reader finds this page: the Chinese copy when it exists, otherwise English. */
export function docsPathForZh(slug: string): string {
  return isDocsTranslated(slug) ? zhDocsPath(slug) : docsPath(slug);
}

/** The Chinese docs route; the first page of the first section is `/zh/docs/`. */
export function zhDocsPath(slug: string): string {
  return slug === DOCS_PAGES[0]?.slug ? ZH_DOCS_PATH : `${ZH_DOCS_PATH}${slug}/`;
}

const SECTION_TITLES: Record<string, string> = {
  "Get started": "上手",
  "Using Ella": "使用 Ella",
  Settings: "设置",
  Apps: "应用",
  Advanced: "进阶",
  "Self-hosting": "自托管",
  "Configure your server": "配置服务器",
};

const PAGE_LABELS: Record<string, string> = {
  "getting-started": "快速开始",
  troubleshooting: "故障排查",
  "bots-and-chats": "机器人与聊天",
  "import-an-agent": "导入智能体",
  integrations: "连接应用",
  routines: "例程",
  pages: "页面",
  computer: "机器人的电脑",
  memory: "记忆",
  skills: "技能",
  approvals: "审批",
  groups: "群组与协作",
  "voice-and-calls": "语音与通话",
  meetings: "会议",
  "messaging-apps": "聊天应用",
  models: "模型",
  "model-subscriptions": "模型订阅",
  spaces: "空间",
  "bot-secrets": "可复用的凭据",
  account: "账户与账单",
  "desktop-app": "桌面应用",
  "mobile-app": "移动应用",
  "fleet-management": "管理机器人的机器人",
  "build-a-plugin": "构建插件",
  board: "工单看板",
  "self-host": "概述",
  "self-host-configuration": "配置",
  "self-host-secrets": "密钥",
  "self-host-production": "生产部署",
  "self-host-upgrading": "升级",
  "self-host-backups": "备份与恢复",
  "self-host-accounts": "登录与账户",
  "self-host-models": "模型",
  "self-host-integrations": "工具与集成",
  "self-host-inbound-email": "机器人邮箱地址",
  "self-host-meetings": "会议机器人",
  "self-host-sandbox-providers": "计算机提供方",
  "self-host-docker-computers": "Docker 计算机",
  "computer-runtime": "计算机运行时",
  "self-host-storage": "存储与加密",
  "self-host-clients": "应用与客户端",
  "self-host-billing": "账单",
  "self-host-observability": "日志与监控",
  "self-host-audit-log": "审计日志",
  "self-host-restricted-network": "受限网络",
};

export const ZH_DOCS_NAV = DOCS_NAV.map((section) => ({
  title: SECTION_TITLES[section.title] ?? section.title,
  pages: section.pages.map((page) => ({
    slug: page.slug,
    label: PAGE_LABELS[page.slug] ?? page.label,
    href: docsPathForZh(page.slug),
  })),
}));

export const ZH_DOCS_PAGES = DOCS_PAGES.map((page) => ({
  slug: page.slug,
  label: PAGE_LABELS[page.slug] ?? page.label,
  section: SECTION_TITLES[page.section] ?? page.section,
  href: docsPathForZh(page.slug),
}));
