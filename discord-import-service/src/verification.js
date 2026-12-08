const STATES = new Set(['testing', 'passed', 'failed', 'blocked', 'skipped']);
const CHECKS = ['publicWork', 'opening', 'reply', 'persistence', 'interaction'];

export function normalizeVerification(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('verification must be an object');
    const allowed = new Set(['cardId', 'state', 'runtime', 'workId', 'checks', 'message']);
    if (Object.keys(value).some(key => !allowed.has(key))) throw new Error('verification contains unsupported fields');
    const { cardId, state, runtime = 'text', workId = '', checks = {}, message = '' } = value;
    if (!/^\d{17,20}$/.test(cardId || '')) throw new Error('verification.cardId is invalid');
    if (!STATES.has(state)) throw new Error('verification.state is invalid');
    if (!['text', 'st-compat'].includes(runtime)) throw new Error('verification.runtime is invalid');
    if (workId && !/^[a-zA-Z0-9_-]{1,128}$/.test(workId)) throw new Error('verification.workId is invalid');
    if (!checks || typeof checks !== 'object' || Array.isArray(checks)) throw new Error('verification.checks is invalid');
    if (Object.entries(checks).some(([key, result]) => !CHECKS.includes(key) || !['passed', 'failed', 'not-applicable'].includes(result))) {
        throw new Error('verification.checks contains invalid results');
    }
    if (typeof message !== 'string' || message.length > 1000) throw new Error('verification.message is too long');
    if (state === 'passed' && (!workId || !CHECKS.every(key => checks[key] === 'passed'
        || (key === 'interaction' && runtime === 'text' && checks[key] === 'not-applicable')))) {
        throw new Error('Passing verification requires a public work, opening, real reply, reload and interaction checks');
    }
    if (state === 'skipped' && (!workId || checks.publicWork !== 'passed'
        || Object.keys(checks).some(key => key !== 'publicWork'))) {
        throw new Error('Skipping play test requires a verified public work and no play-test results');
    }
    if (['failed', 'blocked', 'skipped'].includes(state) && !message.trim()) throw new Error('Verification failure or exemption requires a reason');
    return { cardId, state, runtime, workId, checks, message: message.trim() };
}

export function verificationProgress(job) {
    const items = Object.values(job.importItems || {}).filter(item => item.status === 'imported');
    const count = state => items.filter(item => item.verification?.status === state).length;
    return { total: items.length, passed: count('passed'), failed: count('failed'), skipped: count('skipped'), pending: items.filter(item => !['passed', 'failed', 'skipped'].includes(item.verification?.status)).length };
}
