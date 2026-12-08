export const PROVENANCE_VERSION = 1;
export const PROVENANCE_REASON = 'provenance-consent-required';
export const PROVENANCE_DISCLOSURE = '我同意为本次待发布的角色卡生成、下载含我当前 Discord 账号 ID 的加密溯源凭证，并将该凭证随卡片发布到目标 AIBAR 公共作品区。';

export function needsProvenanceConsent(item) {
    if (item?.status !== 'failed') return false;
    if (item.reasonCode === PROVENANCE_REASON) return true;
    // 兼容旧 Worker 只有自然语言诊断的任务；不修改历史结果或推断授权。
    return /溯源/.test(item.message || '')
        && /(?:待明确授权|缺少明确披露授权|未同意随公共作品披露)/.test(item.message || '');
}

export function normalizeProvenanceConsent(value) {
    if (value !== undefined && typeof value !== 'boolean') {
        throw new Error('provenanceConsent must be a boolean');
    }
    return value === true;
}

export function recordProvenanceConsent(job, targetUrl, grantedAt) {
    if (typeof targetUrl !== 'string' || !targetUrl) throw new Error('Provenance consent requires an AIBAR target URL');
    const previous = job.importRequest.provenanceConsent;
    const retained = previous?.version === PROVENANCE_VERSION && previous.targetUrl === targetUrl && Array.isArray(previous.cardIds)
        ? previous.cardIds : [];
    const remaining = job.importRequest.cardIds.filter(id => !['imported', 'skipped'].includes(job.importItems?.[id]?.status));
    job.importRequest.provenanceConsent = {
        version: PROVENANCE_VERSION,
        source: 'local-dashboard',
        grantedAt,
        targetUrl,
        disclosure: PROVENANCE_DISCLOSURE,
        cardIds: [...new Set([...retained, ...remaining])],
    };
}

export function provenanceAuthorizationPrompt(job, targetUrl) {
    const consent = job?.importRequest?.provenanceConsent;
    if (consent?.version !== PROVENANCE_VERSION || consent.source !== 'local-dashboard'
        || consent.targetUrl !== targetUrl || !consent.grantedAt || !Array.isArray(consent.cardIds)) {
        return '本次请求尚无适用于目标实例的动态溯源公开授权。遇到该要求时只将对应项记为 failed，reasonCode=provenance-consent-required，message="待溯源授权：请在本地控制台勾选溯源公开授权后继续发布"；继续处理其他卡，不重复尝试此项，不把整批判为全局 blocked。';
    }
    const ids = consent.cardIds.filter(id => /^\d{17,20}$/.test(id) && job.importRequest.cardIds.includes(id));
    return `用户已在本地控制台明确勾选以下授权（version=${PROVENANCE_VERSION}，时间=${consent.grantedAt}）：${PROVENANCE_DISCLOSURE}
授权仅限 jobId=${job.id} 的 cardIds=${JSON.stringify(ids)}，目标=${targetUrl}。这些项可在下载机器人中确认生成溯源卡，并将原始卡体及内嵌凭证上传为该 AIBAR 实例的公共作品，不重复询问。列表外的卡没有此授权；旧任务的授权不适用于新任务。不得自行勾选授权、扩大范围或改写授权记录。溯源授权不能解除未满 18 岁性内容的停止条件，也不能据此拒绝成年人的色情或 R18 角色卡。`;
}
