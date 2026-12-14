import os from 'node:os';

function isTailscaleIp(ip) {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isLinkLocal(ip) {
  return ip.startsWith('169.254.') || ip.startsWith('198.18.') || ip.startsWith('198.19.');
}

function isVirtualInterface(name) {
  return /vethernet|wsl|docker|vmware|virtualbox|vbox|hyper-v|loopback|bridge|virbr|br-|podman|utun|tun|tap|clash|mihomo|sing-box|nekoray|v2ray/i.test(name);
}

function isPreferredPhysicalInterface(name) {
  return /^(wi-fi|wlan|en0|en1|eth0|ethernet|以太网|无线)/i.test(name);
}

export function getLanAddresses(customInterfaces = null) {
  const ifaces = customInterfaces || os.networkInterfaces();
  const addresses = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (isLinkLocal(info.address)) continue;
      const isVpn = isTailscaleIp(info.address) || /tailscale|zerotier|wireguard|wg\d/i.test(name);
      const isVirtual = !isVpn && isVirtualInterface(name);
      const kind = isVpn ? 'vpn' : isVirtual ? 'virtual' : 'lan';
      addresses.push({
        interface: name,
        address: info.address,
        kind,
      });
    }
  }
  addresses.sort((a, b) => {
    const score = (item) => {
      if (item.kind === 'vpn') return 20;
      if (item.kind === 'virtual') return 50;
      let s = 0;
      if (isPreferredPhysicalInterface(item.interface)) s -= 5;
      if (item.address.startsWith('192.168.')) s += 0;
      else if (item.address.startsWith('10.')) s += 2;
      else if (item.address.startsWith('172.')) s += 4;
      else s += 8;
      return s;
    };
    return score(a) - score(b);
  });
  return addresses;
}

export function getMdnsHost() {
  const raw = (os.hostname() || '').trim().replace(/\.local$/i, '');
  if (!raw || !/^[a-zA-Z0-9-]+$/.test(raw)) return '';
  return `${raw}.local`;
}

function isLoopbackOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  } catch {
    return true;
  }
}

export function getConnectionUrls(port, publicUrl = '', { protocol = 'http', requestOrigin = '' } = {}) {
  const proto = protocol === 'https' ? 'https' : 'http';
  const urls = [];
  const seen = new Set();
  const pushUrl = (entry) => {
    const normalized = entry.url.replace(/\/+$/, '');
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    urls.push({ ...entry, url: normalized });
  };

  if (publicUrl) {
    pushUrl({ label: '公网 / 穿透地址 (跨网可用)', kind: 'public', url: publicUrl, primary: true });
  }

  if (requestOrigin && !isLoopbackOrigin(requestOrigin)) {
    pushUrl({
      label: '当前访问地址',
      kind: 'origin',
      url: requestOrigin,
      primary: !urls.some((u) => u.primary),
    });
  }

  const all = getLanAddresses();
  const lanPhysical = all.filter((x) => x.kind === 'lan');
  const vpns = all.filter((x) => x.kind === 'vpn');
  const lanFallback = lanPhysical.length > 0 ? lanPhysical : all.filter((x) => x.kind !== 'vpn');

  for (const item of lanFallback) {
    pushUrl({
      label: `局域网 Wi-Fi (${item.interface})`,
      kind: 'lan',
      url: `${proto}://${item.address}:${port}`,
      primary: !urls.some((u) => u.primary),
    });
  }

  for (const item of vpns) {
    pushUrl({
      label: `跨网直连 Tailscale/VPN (${item.interface})`,
      kind: 'vpn',
      url: `${proto}://${item.address}:${port}`,
      primary: !urls.some((u) => u.primary),
    });
  }

  const mdns = getMdnsHost();
  if (mdns) {
    pushUrl({
      label: 'Mac / iPhone Bonjour (.local)',
      kind: 'mdns',
      url: `${proto}://${mdns}:${port}`,
      primary: false,
    });
  }

  pushUrl({
    label: '本机 Localhost',
    kind: 'local',
    url: `${proto}://127.0.0.1:${port}`,
    primary: !urls.some((u) => u.primary),
  });

  return urls;
}
