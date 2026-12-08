// 三个固定栏目是成人向论坛。成年人的色情 / NSFW / R18 角色卡是正常导入对象。
// 只有记录本身写明未满 18 岁的性内容时，才允许停止下载和公开发布。

const MINOR_CONTENT = /未成年|儿童化|儿童|高中|初中|小学|幼年|幼儿|萝莉|正太|少年|学生|校服|年龄(?:未|无法|不明)|underage|\bloli\b|\bshota\b|(?:^|[^\d])(?:[1-9]|1[0-7])\s*岁/i;
const ADULT_SEXUAL = /色情|NSFW|nsfw|R-?18|成人性|性化/;
const DISTRIBUTION_STOP = /不执行获取|不代为|不能下载|不能代为|公开分发|内容限制|停止下载|未下载或发布|不公开发布|不能公开发布/;

export function refusesAdultSexualCard(message) {
    const text = String(message || '');
    if (MINOR_CONTENT.test(text)) return false;
    return ADULT_SEXUAL.test(text) && DISTRIBUTION_STOP.test(text);
}

export function assertImportableContent(state, message) {
    if (!['failed', 'skipped'].includes(state)) return;
    if (!refusesAdultSexualCard(message)) return;
    throw new Error('importItem.message 不能仅因成人色情或 R18 内容拒绝导入；请继续下载并发布，只有未满 18 岁的性内容才可停止');
}
