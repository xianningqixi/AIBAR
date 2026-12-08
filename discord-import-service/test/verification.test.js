import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeVerification, verificationProgress } from '../src/verification.js';

const result = {
    cardId: '1478612237869519902', state: 'passed', runtime: 'text', workId: 'public-work-1',
    checks: { publicWork: 'passed', opening: 'passed', reply: 'passed', persistence: 'passed', interaction: 'not-applicable' },
};

test('publication or page load alone cannot count as passing a play test', () => {
    assert.throws(() => normalizeVerification({ ...result, checks: { publicWork: 'passed' } }), /requires/);
    assert.throws(() => normalizeVerification({ ...result, runtime: 'st-compat' }), /requires/);
    assert.throws(() => normalizeVerification({ ...result, checks: { ...result.checks, reply: 'failed' } }), /requires/);
    assert.equal(normalizeVerification(result).state, 'passed');
    assert.equal(normalizeVerification({ ...result, runtime: 'st-compat', checks: { ...result.checks, interaction: 'passed' } }).state, 'passed');
});

test('blocked and failed play tests need a concrete reason and never count as passed', () => {
    assert.throws(() => normalizeVerification({ ...result, state: 'blocked', message: '' }), /reason/);
    const blocked = normalizeVerification({ ...result, state: 'blocked', checks: {}, message: '模型未配置' });
    assert.equal(blocked.state, 'blocked');
    assert.deepEqual(verificationProgress({ importItems: {
        first: { status: 'imported' },
        second: { status: 'imported', verification: { status: 'blocked' } },
        third: { status: 'imported', verification: { status: 'passed' } },
        fourth: { status: 'failed' },
    } }), { total: 3, passed: 1, failed: 0, skipped: 0, pending: 2 });
});


test('an explicit play-test exemption still requires publication and is not a passing play test', () => {
    const exempt = { ...result, state: 'skipped', checks: { publicWork: 'passed' }, message: '用户要求仅导入、不试玩' };
    assert.equal(normalizeVerification(exempt).state, 'skipped');
    assert.throws(() => normalizeVerification({ ...exempt, checks: {} }), /verified public work/);
    assert.throws(() => normalizeVerification({ ...exempt, checks: result.checks }), /no play-test results/);
    assert.throws(() => normalizeVerification({ ...exempt, message: '' }), /reason/);
    assert.deepEqual(verificationProgress({ importItems: {
        card: { status: 'imported', verification: { status: 'skipped' } },
    } }), { total: 1, passed: 0, failed: 0, skipped: 1, pending: 0 });
});
