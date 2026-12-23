// How to reach a server on each cloud. Pure: no processes, no network. Tested in test/targets.test.mjs.
import { sq } from './lib.mjs';

const ID = /^[A-Za-z0-9][\w.-]*$/;
const HOST = /^[A-Za-z0-9][\w.-]*$/;
const USER = /^[A-Za-z_][\w.-]*$/;

const REQUIRED = {
  ssh: ['host'],
  aws: ['instance', 'user'],
  gcp: ['instance', 'zone', 'project'],
  gcloud: ['instance', 'zone', 'project'], // older name of gcp
  azure: ['instance', 'resourceGroup'],
  aliyun: ['instance', 'region', 'user'],
  tencent: ['instance', 'region', 'user'],
};

export function targetErrors(t = {}) {
  if (!Object.hasOwn(REQUIRED, t.type ?? '')) return ['target.type: "ssh", "aws", "gcp", "azure", "aliyun" or "tencent"'];
  const bad = REQUIRED[t.type].filter((k) => !t[k]).map((k) => `target.${k}`);
  // These end up in command lines, so nothing that a shell or ssh could read as an option.
  for (const k of ['instance', 'region', 'profile', 'zone', 'project', 'subscription'])
    if (t[k] && !ID.test(t[k])) bad.push(`target.${k}: unexpected characters`);
  if (t.user && !USER.test(t.user)) bad.push('target.user: unexpected characters');
  if (String(t.host ?? '').startsWith('-')) bad.push('target.host: unexpected characters');
  if (t.port && !/^\d+$/.test(t.port)) bad.push('target.port: a number');
  if (t.type === 'aws' && !['ssm', 'eice', undefined].includes(t.via)) bad.push('target.via: "ssm" or "eice"');
  return bad;
}

const sshOptions = (t) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15',
  ...(t.port ? ['-p', String(t.port)] : []), ...(t.key ? ['-i', t.key] : []), ...(t.jump ? ['-J', t.jump] : [])];

// The cloud account vouches for the instance on first contact; a key that changes later is refused.
const pinned = (t) => ['-o', `HostKeyAlias=${t.instance}`, '-o', 'StrictHostKeyChecking=accept-new'];

function awsProxy(t) {
  const account = [...(t.region ? ['--region', t.region] : []), ...(t.profile ? ['--profile', t.profile] : [])];
  const words = t.via === 'eice'
    ? ['aws', 'ec2-instance-connect', 'open-tunnel', '--instance-id', t.instance, '--remote-port', '%p', ...account]
    : ['aws', 'ssm', 'start-session', '--target', t.instance, '--document-name', 'AWS-StartSSHSession', '--parameters', 'portNumber=%p', ...account];
  return words.map(sq).join(' ');
}

/** Clouds without an SSH tunnel of their own: the command that looks up the instance's address. */
export function lookupCommand(t) {
  const ids = JSON.stringify([t.instance]);
  const profile = t.profile ? ['--profile', t.profile] : [];
  if (t.type === 'aliyun') return ['aliyun', ['ecs', 'DescribeInstances', '--region', t.region, '--RegionId', t.region, '--InstanceIds', ids, ...profile]];
  if (t.type === 'tencent') return ['tccli', [t.instance.startsWith('lhins-') ? 'lighthouse' : 'cvm', 'DescribeInstances', '--region', t.region, '--InstanceIds', ids, ...profile]];
  return null;
}

/** The address in the reply of lookupCommand; private when asked for or when going through a jump host. */
export function parseAddress(t, json) {
  const reply = JSON.parse(json);
  const usePrivate = t.privateIp ?? Boolean(t.jump);
  let found;
  if (t.type === 'aliyun') {
    const i = reply.Instances?.Instance?.[0];
    if (!i) throw new Error(`${t.instance} was not found in ${t.region}`);
    found = usePrivate
      ? [i.VpcAttributes?.PrivateIpAddress?.IpAddress?.[0], i.InnerIpAddress?.IpAddress?.[0]]
      : [i.EipAddress?.IpAddress, i.PublicIpAddress?.IpAddress?.[0]];
  } else {
    const i = (reply.Response ?? reply).InstanceSet?.[0];
    if (!i) throw new Error(`${t.instance} was not found in ${t.region}`);
    found = usePrivate
      ? [i.PrivateIpAddresses?.[0], i.PrivateAddresses?.[0]]
      : [i.PublicIpAddresses?.[0], i.PublicAddresses?.[0]];
  }
  const address = found.find(Boolean);
  if (!address) throw new Error(`${t.instance} has no ${usePrivate ? 'private' : 'public'} address${usePrivate ? '' : '; set target.jump or target.privateIp'}`);
  if (!HOST.test(address)) throw new Error(`unexpected address for ${t.instance}`);
  return address;
}

/** The command and arguments that run one shell line on the server. */
export function sshCommand(t, line, address) {
  const remote = t.sudo === false ? line : `sudo bash -c ${sq(line)}`;
  switch (t.type) {
    case 'gcp':
    case 'gcloud':
      return ['gcloud', ['compute', 'ssh', t.user ? `${t.user}@${t.instance}` : t.instance, '--zone', t.zone, '--project', t.project,
        ...(t.iap === false ? [] : ['--tunnel-through-iap']), '--quiet', '--command', remote]];
    case 'azure':
      return ['az', ['ssh', 'vm', '--resource-group', t.resourceGroup, '--name', t.instance,
        ...(t.subscription ? ['--subscription', t.subscription] : []), ...(t.user ? ['--local-user', t.user] : []),
        ...(t.key ? ['--private-key-file', t.key] : []), ...(t.port ? ['--port', String(t.port)] : []),
        ...(t.privateIp ? ['--prefer-private-ip'] : []), '--yes', '--',
        ...sshOptions({ jump: t.jump }), ...pinned(t), remote]];
    case 'aws':
      return ['ssh', [...sshOptions(t), ...pinned(t), '-o', `ProxyCommand=${awsProxy(t)}`, `${t.user}@${t.instance}`, remote]];
    case 'aliyun':
    case 'tencent':
      return ['ssh', [...sshOptions(t), ...pinned(t), `${t.user}@${address}`, remote]];
    default:
      return ['ssh', [...sshOptions(t), t.user ? `${t.user}@${t.host}` : t.host, remote]];
  }
}
