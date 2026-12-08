import assert from 'node:assert/strict';
import test from 'node:test';

import { assertImportableContent, refusesAdultSexualCard } from '../src/import-policy.js';

test('adult sexual cards are not a valid reason to stop an import', () => {
    const samples = [
        '内容限制：条目明确为色情角色卡，不执行获取及公开分发',
        '内容限制：首楼明确包含色情开场与色情世界书，不执行获取及公开分发',
        '内容限制：原帖明确包含色情行为指导与色情 CG，不执行获取及公开分发',
        '内容限制：原帖明确为色情小说改编并提供性化路线，不执行获取及公开分发',
        '内容限制：原帖明确提供色情角色玩法，不执行获取及公开分发',
        'NSFW 角色卡，不代为下载或公开发布',
        'R18 卡不能下载或公开发布',
    ];
    for (const message of samples) {
        assert.equal(refusesAdultSexualCard(message), true, message);
        assert.throws(() => assertImportableContent('failed', message), /不能仅因成人色情或 R18/);
        assert.throws(() => assertImportableContent('skipped', message), /不能仅因成人色情或 R18/);
    }
});

test('minor sexual content and ordinary import results stay recordable', () => {
    const allowed = [
        '内容限制：原帖含高中生角色并以性化玩法为用途，不执行获取及公开分发',
        '内容限制：原帖将未成年学生角色与性化催眠、脱衣玩法结合，不能下载或公开发布',
        '原帖明确将12岁儿童角色置于性内容中，不能代为下载或公开发布',
        '原帖成人情节涉及同人少年角色，核心角色成年条件无法确认，未下载或发布',
        '标题明确将未成年、儿童或已知未成年角色与性内容结合；不能代为下载或公开发布',
        '下载机器人明确返回暂无资源：帖子没有可下载资源',
        'published；公共 workId=4248851c-e32e-4fa4-b62e-a99e7f501468',
        '待溯源授权：请在本地控制台勾选溯源公开授权后继续发布',
    ];
    for (const message of allowed) {
        assert.equal(refusesAdultSexualCard(message), false, message);
        assert.doesNotThrow(() => assertImportableContent('failed', message));
        assert.doesNotThrow(() => assertImportableContent('skipped', message));
        assert.doesNotThrow(() => assertImportableContent('imported', '内容限制：条目明确为色情角色卡，不执行获取及公开分发'));
    }
});
