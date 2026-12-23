import assert from 'node:assert/strict';
import test from 'node:test';
import { planningFeature, planningModuleAliases } from '../lib/case-module-tree';
test('legacy scenario paths collapse without truncating custom paths', () => {
 const aliases = planningModuleAliases({feature_points:[{id:'f',module:'登录',name:'Apple ID'}],test_points:[{feature_point_ids:['f'],scenario:'拒绝授权',title:'拒绝后保持未登录'}]});
 assert.equal(aliases['登录/Apple ID/拒绝授权/拒绝后保持未登录'], '登录/Apple ID');
 assert.equal(aliases['登录/Apple ID/自定义分类'], undefined);
 assert.deepEqual(planningModuleAliases(), {});
});

test('planned modules use the explicit primary feature and preserve legacy declaration order', () => {
  const feature_points = [
    { id: 'first', module: '账户', name: '登录' },
    { id: 'second', module: '交易 / 收银台', name: '支付/确认' },
  ];
  const primary = { feature_point_ids: ['first', 'second'], primary_feature_id: 'second', scenario: '二次验证', title: '校验通过' };
  const legacy = { feature_point_ids: ['second', 'first'], scenario: '身份验证', title: '校验失败' };
  assert.equal(planningFeature(feature_points, primary)?.id, 'second');
  assert.equal(planningFeature(feature_points, legacy)?.id, 'first');
  assert.deepEqual(planningModuleAliases({ feature_points, test_points: [primary, legacy] }), {
    '交易/收银台/支付／确认/二次验证/校验通过': '交易/收银台/支付／确认',
    '账户/登录/身份验证/校验失败': '账户/登录',
  });
});
