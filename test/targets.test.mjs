import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { lookupCommand, parseAddress, sshCommand, targetErrors } from '../targets.mjs';

const aws = { type: 'aws', instance: 'i-0abc', user: 'ubuntu', region: 'us-east-1', profile: 'prod' };
const aliyun = { type: 'aliyun', instance: 'i-bp1', region: 'cn-hangzhou', user: 'root' };
const tencent = { type: 'tencent', instance: 'ins-1', region: 'ap-guangzhou', user: 'ubuntu' };
const after = (args, flag) => args[args.indexOf(flag) + 1];

test('every target type is checked', () => {
  for (const t of [aws, aliyun, tencent, { type: 'ssh', host: 'a@b' }, { type: 'azure', instance: 'v', resourceGroup: 'g' },
    { type: 'gcp', instance: 'i', zone: 'z', project: 'p' }, { type: 'gcloud', instance: 'i', zone: 'z', project: 'p' }]) assert.deepEqual(targetErrors(t), []);
  assert.deepEqual(targetErrors({ type: 'aws' }), ['target.instance', 'target.user']);
  assert.match(targetErrors({ type: 'toString' })[0], /target.type/);
  assert.match(targetErrors()[0], /target.type/);
  for (const bad of [{ instance: "i';id;'" }, { region: '-x' }, { user: '-oProxyCommand=id' }, { via: 'x' }, { port: '22 x' }])
    assert.equal(targetErrors({ ...aws, ...bad }).length, 1, JSON.stringify(bad));
  assert.equal(targetErrors({ type: 'ssh', host: '-oProxyCommand=id' }).length, 1);
});

test('ssh and gcp', () => {
  assert.deepEqual(sshCommand({ type: 'ssh', host: 'a@b', sudo: false }, 'ls')[1].slice(-2), ['a@b', 'ls']);
  assert.equal(sshCommand({ type: 'ssh', host: 'a@b' }, 'ls')[1].at(-1), "sudo bash -c 'ls'");
  const g = { type: 'gcp', instance: 'i', zone: 'z', project: 'p' };
  assert.ok(sshCommand(g, 'ls')[1].includes('--tunnel-through-iap'));
  assert.ok(!sshCommand({ ...g, iap: false }, 'ls')[1].includes('--tunnel-through-iap'));
  assert.deepEqual(sshCommand({ ...g, type: 'gcloud' }, 'ls'), sshCommand(g, 'ls'));
});

test('ssh itself accepts the generated options', () => {
  for (const [t, address] of [[aws], [{ ...aws, via: 'eice' }], [{ ...aliyun, jump: 'me@bastion', port: 2222 }, '10.0.0.1'], [tencent, '10.0.0.2']]) {
    const args = sshCommand(t, 'ls', address)[1];
    const out = execFileSync('ssh', ['-G', '-F', '/dev/null', ...args.slice(0, -1)], { encoding: 'utf8' });
    assert.match(out, new RegExp(`^hostkeyalias ${t.instance}$`, 'm'));
    assert.match(out, new RegExp(`^user ${t.user}$`, 'm'));
    if (t.jump) assert.match(out, /^proxyjump me@bastion$/m);
    if (t.type === 'aws') assert.match(out, t.via === 'eice' ? /^proxycommand 'aws' 'ec2-instance-connect' 'open-tunnel'/m : /^proxycommand 'aws' 'ssm' 'start-session'.*'us-east-1' '--profile' 'prod'$/m);
  }
});

test('azure passes ssh options and the command after --', () => {
  const [cmd, args] = sshCommand({ type: 'azure', instance: 'vm', resourceGroup: 'rg', user: 'me', key: '/k', privateIp: true }, 'ls');
  assert.equal(cmd, 'az');
  assert.equal(after(args, '--local-user'), 'me');
  assert.ok(args.indexOf('--prefer-private-ip') < args.indexOf('--'));
  assert.ok(args.indexOf('BatchMode=yes') > args.indexOf('--'));
  assert.equal(args.at(-1), "sudo bash -c 'ls'");
});

test('address lookup on alibaba and tencent cloud', () => {
  assert.equal(after(lookupCommand(aliyun)[1], '--InstanceIds'), '["i-bp1"]');
  assert.equal(lookupCommand(tencent)[1][0], 'cvm');
  assert.equal(lookupCommand({ ...tencent, instance: 'lhins-1' })[1][0], 'lighthouse');
  assert.equal(lookupCommand(aws), null);
  const ali = (i) => JSON.stringify({ Instances: { Instance: i } });
  const vm = { EipAddress: { IpAddress: '' }, PublicIpAddress: { IpAddress: ['1.1.1.1'] }, VpcAttributes: { PrivateIpAddress: { IpAddress: ['10.0.0.1'] } } };
  assert.equal(parseAddress(aliyun, ali([vm])), '1.1.1.1');
  assert.equal(parseAddress(aliyun, ali([{ ...vm, EipAddress: { IpAddress: '2.2.2.2' } }])), '2.2.2.2');
  assert.equal(parseAddress({ ...aliyun, jump: 'b' }, ali([vm])), '10.0.0.1');
  assert.throws(() => parseAddress(aliyun, ali([])), /was not found/);
  const cvm = { InstanceSet: [{ PublicIpAddresses: null, PrivateIpAddresses: ['10.0.0.2'] }] };
  assert.throws(() => parseAddress(tencent, JSON.stringify(cvm)), /no public address/);
  assert.equal(parseAddress({ ...tencent, privateIp: true }, JSON.stringify({ Response: cvm })), '10.0.0.2');
  assert.equal(parseAddress(tencent, JSON.stringify({ InstanceSet: [{ PublicAddresses: ['3.3.3.3'] }] })), '3.3.3.3');
});
