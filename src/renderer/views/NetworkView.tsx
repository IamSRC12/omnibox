import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Calculator,
  Check,
  Clock,
  Copy,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  Network,
  Play,
  Plus,
  QrCode,
  RefreshCw,
  Square,
  Wifi,
} from 'lucide-react';
import QRCode from 'qrcode';
import type { LanInterfaceInfo, NetworkServerStatus } from '../../shared/ipc-schema';
import type { ViewProps } from '../App';
import { formatBytes, getApi, hasElectronApi } from '../lib/api';

type NetTab = 'lan' | 'qr' | 'units' | 'time' | 'bitrate' | 'subnet';
type QrPreset = 'url' | 'wifi' | 'upi' | 'text' | 'vcard' | 'email';
type UnitCategory = 'length' | 'mass' | 'temp' | 'time' | 'speed' | 'energy' | 'pressure';

interface ExtendedStatus extends NetworkServerStatus {
  activeClients?: number;
  sharedFiles?: Array<{ name: string; sizeBytes: number; source: 'dir' | 'extra' }>;
  receivedFiles?: Array<{ name: string; sizeBytes: number; fromIp: string; timestamp: number }>;
}

// ── Pure-TS Code 128B Barcode SVG generator ────────────────────────────────
const CODE128_PATTERNS: readonly string[] = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100', '10001001100',
  '10011001000', '10011000100', '10001100100', '11001001000', '11001000100', '11000100100',
  '10110011100', '10011011100', '10011001110', '10111001100', '10011101100', '10011100110',
  '11001110010', '11001011100', '11001001110', '11011100100', '11001110100', '11101101110',
  '11101001100', '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000', '10001000110',
  '10110001000', '10001101000', '10001100010', '11010001000', '11000101000', '11000100010',
  '10110111000', '10110001110', '10001101110', '10111011000', '10111000110', '10001110110',
  '11101110110', '11010001110', '11000101110', '11011101000', '11011100010', '11011101110',
  '11101011000', '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100', '10010110000',
  '10010000110', '10000101100', '10000100110', '10110010000', '10110000100', '10011010000',
  '10011000010', '10000110100', '10000110010', '11000010010', '11001010000', '11110111010',
  '11000010100', '10001111010', '10100111100', '10010111100', '10010011110', '10111100100',
  '10011110100', '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110', '10111101000',
  '10111100010', '11110101000', '11110100010', '10111011110', '10111101110', '11101011110',
  '11110101110', '11010000100', '11010010000', '11010011100', '1100011101011',
];

function generateCode128Svg(text: string, dark = '#0f1117', light = '#ffffff'): string {
  const safe = text.replace(/[^\x20-\x7e]/g, '') || 'OMNIBOX';
  const codes = [104]; // Start B
  let checksum = 104;
  for (let i = 0; i < safe.length; i++) {
    const val = safe.charCodeAt(i) - 32;
    codes.push(val);
    checksum += val * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const bits = codes.map((c) => CODE128_PATTERNS[c]).join('');
  const moduleW = 2;
  const height = 76;
  const quiet = 16;
  const totalW = bits.length * moduleW + quiet * 2;
  const rects: string[] = [];
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === '1') {
      rects.push(`<rect x="${quiet + i * moduleW}" y="10" width="${moduleW}" height="${height}" fill="${dark}" />`);
    }
  }
  const escaped = safe.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${height + 34}" width="100%" height="${height + 34}">
  <rect width="100%" height="100%" fill="${light}" rx="6"/>
  ${rects.join('')}
  <text x="${totalW / 2}" y="${height + 26}" text-anchor="middle" font-family="monospace" font-size="12" fill="${dark}">${escaped}</text>
</svg>`;
}

// ── Unit & Currency tables ─────────────────────────────────────────────────
const UNIT_DEFS: Record<Exclude<UnitCategory, 'temp'>, Record<string, number>> = {
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254 },
  mass: { kg: 1, g: 0.001, mg: 1e-6, lb: 0.45359237, oz: 0.028349523125, t: 1000 },
  time: { s: 1, ms: 0.001, min: 60, h: 3600, day: 86400, week: 604800 },
  speed: { 'm/s': 1, 'km/h': 1 / 3.6, mph: 0.44704, knot: 0.514444, 'ft/s': 0.3048 },
  energy: { J: 1, kJ: 1000, cal: 4.184, kcal: 4184, Wh: 3600, kWh: 3.6e6 },
  pressure: { Pa: 1, kPa: 1000, bar: 100000, atm: 101325, psi: 6894.757, mmHg: 133.322 },
};

const BYTE_UNITS: Array<{ label: string; factor: number; kind: 'SI' | 'IEC' }> = [
  { label: 'B', factor: 1, kind: 'SI' },
  { label: 'KB', factor: 1e3, kind: 'SI' },
  { label: 'MB', factor: 1e6, kind: 'SI' },
  { label: 'GB', factor: 1e9, kind: 'SI' },
  { label: 'TB', factor: 1e12, kind: 'SI' },
  { label: 'KiB', factor: 1024, kind: 'IEC' },
  { label: 'MiB', factor: 1024 ** 2, kind: 'IEC' },
  { label: 'GiB', factor: 1024 ** 3, kind: 'IEC' },
  { label: 'TiB', factor: 1024 ** 4, kind: 'IEC' },
];

const BUNDLED_CURRENCY_RATES_USD: Record<string, number> = {
  USD: 1,
  INR: 86.4,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 154.2,
  CAD: 1.43,
  AUD: 1.59,
  SGD: 1.35,
  AED: 3.67,
  CHF: 0.9,
};

const WORLD_ZONES: Array<{ city: string; tz: string }> = [
  { city: 'Local System', tz: Intl.DateTimeFormat().resolvedOptions().timeZone },
  { city: 'UTC', tz: 'UTC' },
  { city: 'New York', tz: 'America/New_York' },
  { city: 'London', tz: 'Europe/London' },
  { city: 'Berlin', tz: 'Europe/Berlin' },
  { city: 'Dubai', tz: 'Asia/Dubai' },
  { city: 'Mumbai (IST)', tz: 'Asia/Kolkata' },
  { city: 'Singapore', tz: 'Asia/Singapore' },
  { city: 'Tokyo', tz: 'Asia/Tokyo' },
  { city: 'Sydney', tz: 'Australia/Sydney' },
];

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function ipToInt(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = parseInt(p, 10);
    if (n < 0 || n > 255) return null;
    val = (val << 8) + n;
  }
  return val >>> 0;
}

function intToIp(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export const NetworkView: React.FC<ViewProps> = ({ subTool, settings }) => {
  const initialTab = useMemo<NetTab>(() => {
    const s = (subTool ?? '').toLowerCase();
    if (s.includes('qr') || s.includes('wifi') || s.includes('vcard') || s.includes('barcode')) return 'qr';
    if (s.includes('unit') || s.includes('byte') || s.includes('currency')) return 'units';
    if (s.includes('time') || s.includes('date')) return 'time';
    if (s.includes('bitrate') || s.includes('aspect')) return 'bitrate';
    if (s.includes('subnet') || s.includes('cidr') || s.includes('port') || s.includes('dns')) return 'subnet';
    return 'lan';
  }, [subTool]);

  const [tab, setTab] = useState<NetTab>(initialTab);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (hasElectronApi()) await getApi().clipboard.writeText(text);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 1500);
  };

  // ── LAN File Drop Server State ───────────────────────────────────────────
  const [serverStatus, setServerStatus] = useState<ExtendedStatus>({
    running: false,
    port: 48292,
    host: '0.0.0.0',
    urls: [],
    sharedDir: settings?.downloadDir || '',
    allowUpload: true,
    pinEnabled: false,
    requestCount: 0,
    filesCount: 0,
    activeClients: 0,
    sharedFiles: [],
    receivedFiles: [],
  });
  const [lanInterfaces, setLanInterfaces] = useState<LanInterfaceInfo[]>([]);
  const [lanPort, setLanPort] = useState(48292);
  const [lanDir, setLanDir] = useState(settings?.downloadDir || '');
  const [lanExtraFiles, setLanExtraFiles] = useState<string[]>([]);
  const [lanAllowUpload, setLanAllowUpload] = useState(true);
  const [lanPinEnabled, setLanPinEnabled] = useState(false);
  const [lanPin, setLanPin] = useState('4829');
  const [lanBusy, setLanBusy] = useState(false);
  const [lanError, setLanError] = useState('');

  const refreshInFlightRef = useRef(false);
  const refreshServer = async () => {
    if (!hasElectronApi() || refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    try {
      const [st, ifaces] = await Promise.all([
        getApi().network.serverStatus(),
        getApi().network.interfaces(),
      ]);
      setServerStatus(st as ExtendedStatus);
      setLanInterfaces(ifaces);
      // Functional update: never overwrite a directory the user just picked
      // (the previous closure captured a stale empty lanDir on every poll).
      if (st.sharedDir) setLanDir((prev) => prev || st.sharedDir);
    } catch {
      // ignore
    } finally {
      refreshInFlightRef.current = false;
    }
  };

  useEffect(() => {
    refreshServer();
    const timer = setInterval(() => {
      if (serverStatus.running) refreshServer();
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverStatus.running]);

  const startLanServer = async () => {
    if (!hasElectronApi()) return;
    setLanBusy(true);
    setLanError('');
    try {
      const opts = {
        dir: lanDir || settings?.downloadDir || '',
        port: lanPort,
        allowUpload: lanAllowUpload,
        pin: lanPinEnabled ? lanPin : '',
        extraFiles: lanExtraFiles,
      };
      const st = await getApi().network.serverStart(opts);
      setServerStatus(st as ExtendedStatus);
    } catch (err) {
      setLanError(err instanceof Error ? err.message : 'Failed to start LAN server.');
    } finally {
      setLanBusy(false);
    }
  };

  const stopLanServer = async () => {
    if (!hasElectronApi()) return;
    setLanBusy(true);
    try {
      const st = await getApi().network.serverStop();
      setServerStatus(st as ExtendedStatus);
    } finally {
      setLanBusy(false);
    }
  };

  const pickLanDir = async () => {
    if (!hasElectronApi()) return;
    const d = await getApi().dialog.openFolder({ title: 'Choose folder to share over LAN' });
    if (d) setLanDir(d);
  };

  const addLanFiles = async () => {
    if (!hasElectronApi()) return;
    const files = await getApi().dialog.openFiles({ title: 'Add files to share over LAN' });
    if (files.length) setLanExtraFiles((prev) => Array.from(new Set([...prev, ...files])));
  };

  // ── Custom QR & Barcode Studio State ─────────────────────────────────────
  const [qrPreset, setQrPreset] = useState<QrPreset>('wifi');
  const [qrUrl, setQrUrl] = useState('https://omnibox.local');
  const [wifiSsid, setWifiSsid] = useState('Home_WiFi_5G');
  const [wifiPass, setWifiPass] = useState('omnibox-local-2026');
  const [wifiSec, setWifiSec] = useState<'WPA' | 'WEP' | 'nopass'>('WPA');
  const [wifiHidden, setWifiHidden] = useState(false);
  const [upiId, setUpiId] = useState('name@upi');
  const [upiName, setUpiName] = useState('OmniBox Store');
  const [upiAmt, setUpiAmt] = useState('250');
  const [qrText, setQrText] = useState('OmniBox 100% Offline Toolkit');
  const [vcName, setVcName] = useState('Alex Rivera');
  const [vcPhone, setVcPhone] = useState('+1-555-0142');
  const [vcEmail, setVcEmail] = useState('alex@example.com');
  const [emailTo, setEmailTo] = useState('hello@example.com');
  const [emailSubj, setEmailSubj] = useState('Hello from OmniBox');
  const [qrDark, setQrDark] = useState('#00E676');
  const [qrLight, setQrLight] = useState('#0F1117');
  const [qrEcc, setQrEcc] = useState<'L' | 'M' | 'Q' | 'H'>('H');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrSvg, setQrSvg] = useState('');
  const [barcodeText, setBarcodeText] = useState('OMNIBOX-1400');

  const qrPayload = useMemo(() => {
    switch (qrPreset) {
      case 'url':
        return qrUrl.trim() || 'https://example.com';
      case 'wifi':
        return `WIFI:T:${wifiSec};S:${wifiSsid};P:${wifiSec === 'nopass' ? '' : wifiPass};H:${wifiHidden};;`;
      case 'upi':
        return `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(upiName)}&am=${encodeURIComponent(upiAmt)}&cu=INR`;
      case 'vcard':
        return `BEGIN:VCARD\nVERSION:3.0\nFN:${vcName}\nTEL:${vcPhone}\nEMAIL:${vcEmail}\nEND:VCARD`;
      case 'email':
        return `mailto:${emailTo}?subject=${encodeURIComponent(emailSubj)}`;
      case 'text':
      default:
        return qrText || 'OmniBox';
    }
  }, [qrPreset, qrUrl, wifiSsid, wifiPass, wifiSec, wifiHidden, upiId, upiName, upiAmt, qrText, vcName, vcPhone, vcEmail, emailTo, emailSubj]);

  useEffect(() => {
    let active = true;
    const render = async () => {
      try {
        const [png, svg] = await Promise.all([
          QRCode.toDataURL(qrPayload, {
            width: 320,
            margin: 2,
            errorCorrectionLevel: qrEcc,
            color: { dark: qrDark, light: qrLight },
          }),
          QRCode.toString(qrPayload, {
            type: 'svg',
            width: 320,
            margin: 2,
            errorCorrectionLevel: qrEcc,
            color: { dark: qrDark, light: qrLight },
          }),
        ]);
        if (active) {
          setQrDataUrl(png);
          setQrSvg(svg);
        }
      } catch {
        // ignore invalid color/input
      }
    };
    render();
    return () => {
      active = false;
    };
  }, [qrPayload, qrDark, qrLight, qrEcc]);

  const barcodeSvg = useMemo(() => generateCode128Svg(barcodeText), [barcodeText]);

  const downloadBlob = (filename: string, content: string | Blob, type?: string) => {
    const blob = typeof content === 'string' ? new Blob([content], { type: type || 'text/plain' }) : content;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadQrPng = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `omnibox-qr-${qrPreset}.png`;
    a.click();
  };

  // ── Quick Converter + Units + Currency State ─────────────────────────────
  const [byteVal, setByteVal] = useState('128');
  const [byteFrom, setByteFrom] = useState('GB');
  const [byteTo, setByteTo] = useState('GiB');

  const byteConverted = useMemo(() => {
    const n = parseFloat(byteVal);
    if (!Number.isFinite(n)) return '0';
    const f1 = BYTE_UNITS.find((u) => u.label === byteFrom)?.factor ?? 1;
    const f2 = BYTE_UNITS.find((u) => u.label === byteTo)?.factor ?? 1;
    const res = (n * f1) / f2;
    return res >= 1000 ? res.toFixed(1) : res.toFixed(res >= 1 ? 2 : 6);
  }, [byteVal, byteFrom, byteTo]);

  const [currAmt, setCurrAmt] = useState('100');
  const [currFrom, setCurrFrom] = useState('USD');
  const [currTo, setCurrTo] = useState('INR');
  const [rates, setRates] = useState<Record<string, number>>(BUNDLED_CURRENCY_RATES_USD);
  const [ratesNote, setRatesNote] = useState('Bundled offline reference rates (2025-Q1)');

  const currConverted = useMemo(() => {
    const n = parseFloat(currAmt);
    if (!Number.isFinite(n)) return '0.00';
    const inUsd = n / (rates[currFrom] || 1);
    return (inUsd * (rates[currTo] || 1)).toFixed(2);
  }, [currAmt, currFrom, currTo, rates]);

  const tryRefreshRates = async () => {
    setRatesNote('Refreshing rates...');
    try {
      const resp = await fetch('https://open.er-api.com/v6/latest/USD');
      if (!resp.ok) throw new Error('HTTP error');
      const data = (await resp.json()) as { rates?: Record<string, number> };
      if (data.rates) {
        const next: Record<string, number> = { ...rates };
        for (const k of Object.keys(BUNDLED_CURRENCY_RATES_USD)) {
          if (typeof data.rates[k] === 'number') next[k] = data.rates[k];
        }
        setRates(next);
        setRatesNote(`Updated online at ${new Date().toLocaleTimeString()}`);
      }
    } catch {
      setRatesNote('Offline — using bundled 2025-Q1 reference rates');
    }
  };

  const [unitCat, setUnitCat] = useState<UnitCategory>('length');
  const [unitVal, setUnitVal] = useState('10');
  const [unitFrom, setUnitFrom] = useState('km');
  const [unitTo, setUnitTo] = useState('mi');

  const unitOptions = unitCat === 'temp' ? ['C', 'F', 'K'] : Object.keys(UNIT_DEFS[unitCat]);
  const unitConverted = useMemo(() => {
    const v = parseFloat(unitVal);
    if (!Number.isFinite(v)) return '0';
    if (unitCat === 'temp') {
      let c = v;
      if (unitFrom === 'F') c = (v - 32) * (5 / 9);
      else if (unitFrom === 'K') c = v - 273.15;
      if (unitTo === 'C') return c.toFixed(2);
      if (unitTo === 'F') return ((c * 9) / 5 + 32).toFixed(2);
      return (c + 273.15).toFixed(2);
    }
    const table = UNIT_DEFS[unitCat];
    const base = v * (table[unitFrom] ?? 1);
    const out = base / (table[unitTo] ?? 1);
    return Math.abs(out) < 0.001 && out !== 0 ? out.toExponential(4) : out.toFixed(4).replace(/\.?0+$/, '');
  }, [unitCat, unitVal, unitFrom, unitTo]);

  // ── Video Bitrate & Aspect Ratio State ───────────────────────────────────
  const [bitrateMbps, setBitrateMbps] = useState('45');
  const [durationSec, setDurationSec] = useState('3600');
  const [audioKbps, setAudioKbps] = useState('192');
  const [aspectW, setAspectW] = useState('3840');
  const [aspectH, setAspectH] = useState('2160');
  const [scaleTargetW, setScaleTargetW] = useState('1920');

  const estimatedSizeGb = useMemo(() => {
    const vMbps = Math.max(0, parseFloat(bitrateMbps) || 0);
    const aMbps = Math.max(0, (parseFloat(audioKbps) || 0) / 1000);
    const sec = Math.max(0, parseFloat(durationSec) || 0);
    const totalBytes = ((vMbps + aMbps) * 1_000_000 * sec) / 8;
    return totalBytes / 1_000_000_000;
  }, [bitrateMbps, audioKbps, durationSec]);

  const aspectInfo = useMemo(() => {
    const w = Math.max(1, parseInt(aspectW, 10) || 16);
    const h = Math.max(1, parseInt(aspectH, 10) || 9);
    const d = gcd(w, h);
    const sw = Math.max(1, parseInt(scaleTargetW, 10) || 1920);
    const sh = Math.round((sw * h) / w);
    return { ratio: `${w / d}:${h / d}`, decimal: (w / h).toFixed(3), scaled: `${sw} × ${sh}` };
  }, [aspectW, aspectH, scaleTargetW]);

  // ── Timezone & Date State ────────────────────────────────────────────────
  const [nowTick, setNowTick] = useState(() => new Date());
  const [dateA, setDateA] = useState(() => new Date().toISOString().slice(0, 10));
  const [dateB, setDateB] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [addDays, setAddDays] = useState('90');

  useEffect(() => {
    if (tab !== 'time') return;
    const t = setInterval(() => setNowTick(new Date()), 1000);
    return () => clearInterval(t);
  }, [tab]);

  const dateDiffDays = useMemo(() => {
    const a = new Date(dateA).getTime();
    const b = new Date(dateB).getTime();
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const diffMs = b - a;
    return { days: Math.round(diffMs / 86_400_000), hours: Math.round(diffMs / 3_600_000) };
  }, [dateA, dateB]);

  const addedDate = useMemo(() => {
    const d = new Date(dateA);
    if (Number.isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + (parseInt(addDays, 10) || 0));
    return d.toDateString();
  }, [dateA, addDays]);

  // ── IPv4 Subnet, DNS Lookup & TCP Ping State ─────────────────────────────
  const [cidrIp, setCidrIp] = useState('192.168.1.42');
  const [cidrPrefix, setCidrPrefix] = useState(24);
  const [diagHost, setDiagHost] = useState('1.1.1.1');
  const [diagPort, setDiagPort] = useState('53');
  const [diagBusy, setDiagBusy] = useState(false);
  const [pingResult, setPingResult] = useState<{ open: boolean; latencyMs?: number; resolvedIp?: string; error?: string } | null>(null);
  const [dnsRecords, setDnsRecords] = useState<Record<string, string[]> | null>(null);
  const [dnsMeta, setDnsMeta] = useState('');

  const subnetInfo = useMemo(() => {
    const ipInt = ipToInt(cidrIp);
    if (ipInt === null) return null;
    const p = Math.max(0, Math.min(32, cidrPrefix));
    const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
    const wildcard = (~mask) >>> 0;
    const network = (ipInt & mask) >>> 0;
    const broadcast = (network | wildcard) >>> 0;
    const totalHosts = 2 ** (32 - p);
    const usableHosts = p >= 31 ? totalHosts : Math.max(0, totalHosts - 2);
    const firstUsable = p >= 31 ? network : network + 1;
    const lastUsable = p >= 31 ? broadcast : broadcast - 1;
    return {
      mask: intToIp(mask),
      wildcard: intToIp(wildcard),
      network: intToIp(network),
      broadcast: intToIp(broadcast),
      range: `${intToIp(firstUsable)} – ${intToIp(lastUsable)}`,
      totalHosts,
      usableHosts,
    };
  }, [cidrIp, cidrPrefix]);

  const runTcpPing = async () => {
    if (!hasElectronApi()) return;
    setDiagBusy(true);
    setPingResult(null);
    try {
      const res = await getApi().network.checkPort(diagHost, parseInt(diagPort, 10) || 80);
      setPingResult(res);
    } finally {
      setDiagBusy(false);
    }
  };

  const runDnsLookup = async () => {
    if (!hasElectronApi()) return;
    setDiagBusy(true);
    setDnsRecords(null);
    setDnsMeta('');
    try {
      const res = (await getApi().network.checkPort(diagHost, 0)) as {
        open: boolean;
        latencyMs?: number;
        records?: Record<string, string[]>;
        error?: string;
      };
      setDnsRecords(res.records ?? {});
      setDnsMeta(res.open ? `Resolved in ${res.latencyMs ?? 0}ms` : res.error || 'No records found.');
    } finally {
      setDiagBusy(false);
    }
  };

  const TABS: Array<{ id: NetTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'lan', label: 'LAN Wi-Fi File Drop', icon: Wifi },
    { id: 'qr', label: 'QR & Barcode Maker', icon: QrCode },
    { id: 'units', label: 'Unit & Currency', icon: ArrowLeftRight },
    { id: 'time', label: 'Timezone & Date', icon: Clock },
    { id: 'bitrate', label: 'Bitrate & Aspect Calc', icon: Calculator },
    { id: 'subnet', label: 'IPv4 Subnet & DNS', icon: Network },
  ];

  const primaryLanUrl = serverStatus.urls[0] || `http://${lanInterfaces[0]?.address || '127.0.0.1'}:${lanPort}`;

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-4">
      {/* Tab Bar (matching Screen 12 mockup) */}
      <div className="ob-card p-1.5 flex items-center gap-1 overflow-x-auto">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'bg-primary-soft text-primary border border-primary/40'
                  : 'text-muted hover:text-ink hover:bg-hover border border-transparent'
              }`}
            >
              {t.id === 'lan' && serverStatus.running && (
                <span className="w-1.5 h-1.5 rounded-full bg-accent" />
              )}
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: LAN WI-FI FILE DROP (exact layout of Screen 12 mockup) */}
      {tab === 'lan' && (
        <div className="grid grid-cols-1 xl:grid-cols-[1.1fr_1fr] gap-4 items-start">
          {/* Left: LAN Server Card */}
          <div className="ob-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wifi className="w-4 h-4 text-primary" />
                <h2 className="text-base font-semibold text-ink">LAN Wi-Fi File Drop Server</h2>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${
                  serverStatus.running
                    ? 'bg-accent-soft text-accent border-accent/40'
                    : 'bg-elevated text-subtle border-border'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${serverStatus.running ? 'bg-accent' : 'bg-subtle'}`} />
                {serverStatus.running ? `Active · ${primaryLanUrl.replace('http://', '')}` : 'Server Stopped'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              {serverStatus.running ? (
                <button
                  type="button"
                  disabled={lanBusy}
                  onClick={stopLanServer}
                  className="px-3.5 py-1.5 rounded-lg bg-danger/20 border border-danger/50 text-danger font-medium flex items-center gap-1.5 hover:bg-danger/30"
                >
                  <Square className="w-3 h-3" /> Stop Server
                </button>
              ) : (
                <button
                  type="button"
                  disabled={lanBusy}
                  onClick={startLanServer}
                  className="ob-btn-accent px-3.5 py-1.5 text-xs flex items-center gap-1.5"
                >
                  <Play className="w-3 h-3" /> Start Server
                </button>
              )}
              <label className="flex items-center gap-1.5 text-muted">
                Port:
                <input
                  type="number"
                  value={lanPort}
                  disabled={serverStatus.running}
                  onChange={(e) => setLanPort(Number(e.target.value) || 48292)}
                  className="ob-input w-20 px-2 py-1 text-xs font-mono"
                />
              </label>
              <span className="text-muted">
                Active Clients: <strong className="text-ink">{serverStatus.activeClients ?? 0}</strong>
              </span>
              <span className="text-muted">
                Requests: <strong className="text-ink">{serverStatus.requestCount}</strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-muted">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lanAllowUpload}
                  disabled={serverStatus.running}
                  onChange={(e) => setLanAllowUpload(e.target.checked)}
                />
                Allow Phone Uploads
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lanPinEnabled}
                  disabled={serverStatus.running}
                  onChange={(e) => setLanPinEnabled(e.target.checked)}
                />
                Require PIN
              </label>
              {lanPinEnabled && (
                <input
                  value={lanPin}
                  disabled={serverStatus.running}
                  onChange={(e) => setLanPin(e.target.value.slice(0, 8))}
                  placeholder="PIN"
                  className="ob-input w-24 px-2 py-1 text-xs font-mono tracking-widest"
                />
              )}
            </div>

            {lanError && (
              <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded px-3 py-2">{lanError}</div>
            )}

            {/* QR Center Card */}
            <div className="rounded-xl bg-elevated/60 border border-border p-5 flex flex-col items-center gap-3 text-center">
              {serverStatus.running && serverStatus.qrDataUrl ? (
                <img src={serverStatus.qrDataUrl} alt="LAN Share QR" className="w-40 h-40 rounded-lg bg-white p-1.5" />
              ) : (
                <div className="w-40 h-40 rounded-lg bg-canvas border border-dashed border-border-strong flex flex-col items-center justify-center gap-2 text-subtle">
                  <QrCode className="w-10 h-10 opacity-40" />
                  <span className="text-[11px]">Start server to generate QR</span>
                </div>
              )}
              <div className="text-xs text-muted">Scan with Mobile to Access / Drop Files</div>
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-canvas border border-border">
                <code className="text-xs font-mono text-ink">{primaryLanUrl}</code>
                <button
                  type="button"
                  onClick={() => copy('lan-url', primaryLanUrl)}
                  className="ob-btn-ghost px-2 py-0.5 text-[11px] flex items-center gap-1"
                >
                  {copiedId === 'lan-url' ? <Check className="w-3 h-3 text-accent" /> : <Copy className="w-3 h-3" />}
                  Copy URL
                </button>
              </div>
              <div className="text-[11px] text-subtle">No internet required · Direct local Wi-Fi transfer</div>
            </div>

            {/* Shared Files List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">
                  Shared Folder &amp; Files ({serverStatus.sharedFiles?.length ?? lanExtraFiles.length})
                </span>
                <div className="flex gap-1.5">
                  <button type="button" onClick={pickLanDir} className="ob-btn-ghost px-2 py-1 text-[11px] flex items-center gap-1">
                    <FolderOpen className="w-3 h-3" /> Folder
                  </button>
                  <button type="button" onClick={addLanFiles} className="ob-btn-ghost px-2 py-1 text-[11px] flex items-center gap-1">
                    <Plus className="w-3 h-3" /> Add Files
                  </button>
                </div>
              </div>
              {lanDir && <div className="text-[11px] font-mono text-subtle truncate">Dir: {lanDir}</div>}
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {(serverStatus.sharedFiles ?? []).slice(0, 20).map((f) => (
                  <div key={f.name} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-canvas border border-border text-xs">
                    <div className="min-w-0">
                      <div className="text-ink truncate font-medium">{f.name}</div>
                      <div className="text-[11px] text-subtle">{formatBytes(f.sizeBytes)}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded text-[10px] bg-accent-soft text-accent">Ready</span>
                  </div>
                ))}
                {!(serverStatus.sharedFiles?.length) && lanExtraFiles.map((p) => (
                  <div key={p} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-canvas border border-border text-xs">
                    <span className="truncate text-ink">{p.split(/[\\/]/).pop()}</span>
                    <button
                      type="button"
                      onClick={() => setLanExtraFiles((prev) => prev.filter((x) => x !== p))}
                      className="text-subtle hover:text-danger text-[11px]"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Received Files Log */}
            {(serverStatus.receivedFiles?.length ?? 0) > 0 && (
              <div className="pt-2 border-t border-border space-y-1.5">
                <div className="text-xs font-semibold text-accent">Live Received Uploads</div>
                {serverStatus.receivedFiles!.slice(0, 6).map((r, i) => (
                  <div key={i} className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded bg-accent-soft/50 text-ink">
                    <span className="truncate">{r.name}</span>
                    <span className="text-muted font-mono shrink-0 ml-2">
                      {formatBytes(r.sizeBytes)} · {r.fromIp}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Right Column Stacked Cards (exact match to Screen 12 mockup) */}
          <div className="space-y-4">
            {/* Compact Custom QR Studio */}
            <div className="ob-card p-5 space-y-3">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-primary" />
                <h2 className="text-base font-semibold text-ink">Custom QR &amp; Wi-Fi Code Studio</h2>
              </div>
              <div className="flex flex-wrap gap-1 border-b border-border pb-2">
                {([
                  ['url', 'URL'],
                  ['wifi', 'Wi-Fi'],
                  ['upi', 'UPI / Pay'],
                  ['text', 'Text'],
                  ['vcard', 'vCard'],
                  ['email', 'Email'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setQrPreset(id)}
                    className={`px-2.5 py-1 rounded text-xs transition-colors ${
                      qrPreset === id ? 'bg-primary-soft text-primary font-medium' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[1fr_140px] gap-3 items-start">
                <div className="space-y-2.5 text-xs">
                  {qrPreset === 'url' && (
                    <input value={qrUrl} onChange={(e) => setQrUrl(e.target.value)} className="ob-input w-full px-3 py-2 text-xs" placeholder="https://..." />
                  )}
                  {qrPreset === 'wifi' && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <input value={wifiSsid} onChange={(e) => setWifiSsid(e.target.value)} placeholder="SSID" className="ob-input px-2.5 py-1.5 text-xs" />
                        <input value={wifiPass} onChange={(e) => setWifiPass(e.target.value)} placeholder="Password" className="ob-input px-2.5 py-1.5 text-xs" />
                      </div>
                      <div className="flex items-center gap-3">
                        <select value={wifiSec} onChange={(e) => setWifiSec(e.target.value as 'WPA' | 'WEP' | 'nopass')} className="ob-input px-2 py-1 text-xs">
                          <option value="WPA">WPA / WPA2 / WPA3</option>
                          <option value="WEP">WEP</option>
                          <option value="nopass">Open (No Password)</option>
                        </select>
                        <label className="flex items-center gap-1.5 text-muted cursor-pointer">
                          <input type="checkbox" checked={wifiHidden} onChange={(e) => setWifiHidden(e.target.checked)} />
                          Hidden
                        </label>
                      </div>
                    </>
                  )}
                  {qrPreset === 'upi' && (
                    <div className="grid grid-cols-2 gap-2">
                      <input value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="VPA (name@upi)" className="ob-input px-2.5 py-1.5 text-xs col-span-2" />
                      <input value={upiName} onChange={(e) => setUpiName(e.target.value)} placeholder="Payee Name" className="ob-input px-2.5 py-1.5 text-xs" />
                      <input value={upiAmt} onChange={(e) => setUpiAmt(e.target.value)} placeholder="Amount (INR)" className="ob-input px-2.5 py-1.5 text-xs" />
                    </div>
                  )}
                  {qrPreset === 'text' && (
                    <textarea value={qrText} onChange={(e) => setQrText(e.target.value)} className="ob-input w-full h-16 p-2 text-xs resize-none" />
                  )}
                  {qrPreset === 'vcard' && (
                    <div className="grid grid-cols-2 gap-2">
                      <input value={vcName} onChange={(e) => setVcName(e.target.value)} placeholder="Full Name" className="ob-input px-2.5 py-1.5 text-xs col-span-2" />
                      <input value={vcPhone} onChange={(e) => setVcPhone(e.target.value)} placeholder="Phone" className="ob-input px-2.5 py-1.5 text-xs" />
                      <input value={vcEmail} onChange={(e) => setVcEmail(e.target.value)} placeholder="Email" className="ob-input px-2.5 py-1.5 text-xs" />
                    </div>
                  )}
                  {qrPreset === 'email' && (
                    <div className="space-y-2">
                      <input value={emailTo} onChange={(e) => setEmailTo(e.target.value)} placeholder="Recipient Email" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                      <input value={emailSubj} onChange={(e) => setEmailSubj(e.target.value)} placeholder="Subject" className="ob-input w-full px-2.5 py-1.5 text-xs" />
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <label className="space-y-1 text-[11px] text-subtle">
                      <span>Foreground</span>
                      <div className="flex items-center gap-1 ob-input px-1.5 py-1">
                        <input type="color" value={qrDark} onChange={(e) => setQrDark(e.target.value)} className="w-4 h-4 bg-transparent border-0 cursor-pointer" />
                        <span className="font-mono text-[10px] text-ink">{qrDark}</span>
                      </div>
                    </label>
                    <label className="space-y-1 text-[11px] text-subtle">
                      <span>Background</span>
                      <div className="flex items-center gap-1 ob-input px-1.5 py-1">
                        <input type="color" value={qrLight} onChange={(e) => setQrLight(e.target.value)} className="w-4 h-4 bg-transparent border-0 cursor-pointer" />
                        <span className="font-mono text-[10px] text-ink">{qrLight}</span>
                      </div>
                    </label>
                    <label className="space-y-1 text-[11px] text-subtle">
                      <span>Correction</span>
                      <select value={qrEcc} onChange={(e) => setQrEcc(e.target.value as 'L' | 'M' | 'Q' | 'H')} className="ob-input w-full px-1.5 py-1 text-[11px]">
                        <option value="L">L (7%)</option>
                        <option value="M">M (15%)</option>
                        <option value="Q">Q (25%)</option>
                        <option value="H">H (30%)</option>
                      </select>
                    </label>
                  </div>
                </div>

                <div className="flex flex-col items-center gap-2">
                  {qrDataUrl && <img src={qrDataUrl} alt="Custom QR" className="w-32 h-32 rounded-lg border border-border" />}
                  <button
                    type="button"
                    onClick={() => downloadBlob(`omnibox-qr-${qrPreset}.svg`, qrSvg, 'image/svg+xml')}
                    className="ob-btn-ghost w-full py-1 text-[11px] flex items-center justify-center gap-1"
                  >
                    <Download className="w-3 h-3" /> SVG
                  </button>
                  <button
                    type="button"
                    onClick={downloadQrPng}
                    className="ob-btn-accent w-full py-1 text-[11px] flex items-center justify-center gap-1"
                  >
                    <Download className="w-3 h-3" /> PNG
                  </button>
                  <button
                    type="button"
                    onClick={() => copy('qr-b64', qrDataUrl)}
                    className="ob-btn-ghost w-full py-1 text-[11px]"
                  >
                    {copiedId === 'qr-b64' ? 'Copied!' : 'Copy Base64'}
                  </button>
                </div>
              </div>
            </div>

            {/* Quick Unit & Video Bitrate Card */}
            <div className="ob-card p-5 space-y-3">
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-4 h-4 text-primary" />
                <h2 className="text-base font-semibold text-ink">Quick Unit &amp; Video Bitrate Converter</h2>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] text-subtle">Storage Capacity (GB ↔ GiB)</div>
                <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
                  <div className="flex ob-input overflow-hidden">
                    <input value={byteVal} onChange={(e) => setByteVal(e.target.value)} className="flex-1 min-w-0 bg-transparent px-2.5 py-1.5 text-xs font-mono outline-none" />
                    <select value={byteFrom} onChange={(e) => setByteFrom(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                      {BYTE_UNITS.map((u) => <option key={u.label} value={u.label}>{u.label}</option>)}
                    </select>
                  </div>
                  <ArrowLeftRight className="w-3.5 h-3.5 text-subtle" />
                  <div className="flex ob-input overflow-hidden">
                    <input readOnly value={byteConverted} className="flex-1 min-w-0 bg-transparent px-2.5 py-1.5 text-xs font-mono text-accent outline-none" />
                    <select value={byteTo} onChange={(e) => setByteTo(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                      {BYTE_UNITS.map((u) => <option key={u.label} value={u.label}>{u.label}</option>)}
                    </select>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] text-subtle">Video Bitrate &amp; Duration → Estimated Size</div>
                <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-center">
                  <input value={bitrateMbps} onChange={(e) => setBitrateMbps(e.target.value)} className="ob-input px-2.5 py-1.5 text-xs font-mono" placeholder="Mbps" />
                  <select value={durationSec} onChange={(e) => setDurationSec(e.target.value)} className="ob-input px-2 py-1.5 text-xs">
                    <option value="60">1 min</option>
                    <option value="600">10 min</option>
                    <option value="1800">30 min</option>
                    <option value="3600">1 hour</option>
                    <option value="7200">2 hours</option>
                  </select>
                  <div className="px-3 py-1.5 rounded-lg bg-accent-soft border border-accent/40 text-right">
                    <div className="text-[10px] text-accent">Est. Size</div>
                    <div className="text-xs font-bold font-mono text-accent">~{estimatedSizeGb.toFixed(2)} GB</div>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-subtle">
                  <span>Currency ({currFrom} ↔ {currTo})</span>
                  <span>{ratesNote}</span>
                </div>
                <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
                  <div className="flex ob-input overflow-hidden">
                    <input value={currAmt} onChange={(e) => setCurrAmt(e.target.value)} className="flex-1 min-w-0 bg-transparent px-2.5 py-1.5 text-xs font-mono outline-none" />
                    <select value={currFrom} onChange={(e) => setCurrFrom(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                      {Object.keys(rates).map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                  <ArrowLeftRight className="w-3.5 h-3.5 text-subtle" />
                  <div className="flex ob-input overflow-hidden">
                    <input readOnly value={currConverted} className="flex-1 min-w-0 bg-transparent px-2.5 py-1.5 text-xs font-mono text-ink outline-none" />
                    <select value={currTo} onChange={(e) => setCurrTo(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                      {Object.keys(rates).map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: FULL QR & CODE 128 BARCODE MAKER */}
      {tab === 'qr' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="ob-card p-5 space-y-4">
            <h2 className="text-base font-semibold text-ink">QR Code Generator (SVG / PNG)</h2>
            <div className="flex flex-wrap gap-1.5">
              {(['url', 'wifi', 'upi', 'text', 'vcard', 'email'] as QrPreset[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setQrPreset(p)}
                  className={`px-3 py-1 rounded-lg text-xs uppercase ${qrPreset === p ? 'bg-primary text-white' : 'ob-btn-ghost'}`}
                >
                  {p}
                </button>
              ))}
            </div>
            <div className="p-3 rounded-lg bg-canvas border border-border font-mono text-[11px] text-muted break-all">
              {qrPayload}
            </div>
            <div className="flex flex-col items-center gap-3 p-4 rounded-xl bg-elevated/50 border border-border">
              {qrDataUrl && <img src={qrDataUrl} alt="QR Code" className="w-48 h-48 rounded-lg" />}
              <div className="flex gap-2">
                <button type="button" onClick={() => downloadBlob(`omnibox-qr-${qrPreset}.svg`, qrSvg, 'image/svg+xml')} className="ob-btn-ghost px-3 py-1.5 text-xs">
                  Download SVG
                </button>
                <button type="button" onClick={downloadQrPng} className="ob-btn-accent px-3 py-1.5 text-xs">
                  Download PNG
                </button>
              </div>
            </div>
          </div>

          <div className="ob-card p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-ink">Code 128 Barcode Generator</h2>
              <p className="text-xs text-muted">Pure offline TypeScript Code 128B vector SVG generator</p>
            </div>
            <input
              value={barcodeText}
              onChange={(e) => setBarcodeText(e.target.value)}
              placeholder="Enter ASCII barcode value..."
              className="ob-input w-full px-3 py-2 font-mono text-sm"
            />
            <div
              className="p-4 rounded-xl bg-white border border-border flex items-center justify-center"
              dangerouslySetInnerHTML={{ __html: barcodeSvg }}
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => downloadBlob(`barcode-${barcodeText || 'code128'}.svg`, barcodeSvg, 'image/svg+xml')}
                className="ob-btn-primary px-3.5 py-1.5 text-xs"
              >
                Download Barcode SVG
              </button>
              <button type="button" onClick={() => copy('bc-svg', barcodeSvg)} className="ob-btn-ghost px-3 py-1.5 text-xs">
                {copiedId === 'bc-svg' ? 'Copied SVG' : 'Copy SVG'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: UNIT, BYTE & CURRENCY CONVERTER */}
      {tab === 'units' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="ob-card p-5 space-y-4">
            <h2 className="text-base font-semibold text-ink">Physical Unit Converter</h2>
            <div className="flex flex-wrap gap-1.5">
              {(['length', 'mass', 'temp', 'time', 'speed', 'energy', 'pressure'] as UnitCategory[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setUnitCat(cat);
                    const opts = cat === 'temp' ? ['C', 'F', 'K'] : Object.keys(UNIT_DEFS[cat]);
                    setUnitFrom(opts[0]);
                    setUnitTo(opts[1] ?? opts[0]);
                  }}
                  className={`px-2.5 py-1 rounded text-xs capitalize ${unitCat === cat ? 'bg-primary text-white' : 'ob-btn-ghost'}`}
                >
                  {cat}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
              <div className="flex ob-input overflow-hidden">
                <input value={unitVal} onChange={(e) => setUnitVal(e.target.value)} className="flex-1 min-w-0 bg-transparent px-3 py-2 text-sm font-mono outline-none" />
                <select value={unitFrom} onChange={(e) => setUnitFrom(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                  {unitOptions.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
              <ArrowLeftRight className="w-4 h-4 text-subtle" />
              <div className="flex ob-input overflow-hidden">
                <input readOnly value={unitConverted} className="flex-1 min-w-0 bg-transparent px-3 py-2 text-sm font-mono text-accent outline-none" />
                <select value={unitTo} onChange={(e) => setUnitTo(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                  {unitOptions.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div>
          </div>

          <div className="ob-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-ink">Offline Currency Converter</h2>
                <p className="text-[11px] text-subtle">{ratesNote}</p>
              </div>
              <button type="button" onClick={tryRefreshRates} className="ob-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1">
                <RefreshCw className="w-3 h-3" /> Refresh Online
              </button>
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
              <div className="flex ob-input overflow-hidden">
                <input value={currAmt} onChange={(e) => setCurrAmt(e.target.value)} className="flex-1 min-w-0 bg-transparent px-3 py-2 text-sm font-mono outline-none" />
                <select value={currFrom} onChange={(e) => setCurrFrom(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                  {Object.keys(rates).map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <ArrowLeftRight className="w-4 h-4 text-subtle" />
              <div className="flex ob-input overflow-hidden">
                <input readOnly value={currConverted} className="flex-1 min-w-0 bg-transparent px-3 py-2 text-sm font-mono text-accent outline-none" />
                <select value={currTo} onChange={(e) => setCurrTo(e.target.value)} className="bg-elevated px-2 text-xs text-muted outline-none">
                  {Object.keys(rates).map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
            <div className="text-[11px] font-mono text-muted">
              1 {currFrom} = {((rates[currTo] || 1) / (rates[currFrom] || 1)).toFixed(4)} {currTo}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: TIMEZONE & DATE CALCULATOR */}
      {tab === 'time' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {WORLD_ZONES.map((z) => {
              let timeStr = '';
              let dateStr = '';
              try {
                timeStr = nowTick.toLocaleTimeString([], { timeZone: z.tz, hour: '2-digit', minute: '2-digit', second: '2-digit' });
                dateStr = nowTick.toLocaleDateString([], { timeZone: z.tz, weekday: 'short', month: 'short', day: 'numeric' });
              } catch {
                timeStr = nowTick.toLocaleTimeString();
              }
              return (
                <div key={z.city} className="ob-card p-3.5 space-y-1">
                  <div className="text-[11px] text-subtle truncate">{z.city}</div>
                  <div className="text-lg font-semibold font-mono text-ink">{timeStr}</div>
                  <div className="text-[11px] text-muted">{dateStr}</div>
                </div>
              );
            })}
          </div>
          <div className="ob-card p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">Date Difference</h3>
              <div className="flex gap-2">
                <input type="date" value={dateA} onChange={(e) => setDateA(e.target.value)} className="ob-input flex-1 px-2.5 py-1.5 text-xs" />
                <input type="date" value={dateB} onChange={(e) => setDateB(e.target.value)} className="ob-input flex-1 px-2.5 py-1.5 text-xs" />
              </div>
              {dateDiffDays && (
                <div className="text-xs font-mono text-accent">
                  {dateDiffDays.days} days ({dateDiffDays.hours.toLocaleString()} hours)
                </div>
              )}
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-ink">Add / Subtract Days</h3>
              <div className="flex gap-2 items-center">
                <input type="number" value={addDays} onChange={(e) => setAddDays(e.target.value)} className="ob-input w-28 px-2.5 py-1.5 text-xs font-mono" />
                <span className="text-xs text-muted">days from {dateA} = <strong className="text-ink">{addedDate}</strong></span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: BITRATE & ASPECT RATIO */}
      {tab === 'bitrate' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="ob-card p-5 space-y-3">
            <h2 className="text-base font-semibold text-ink">Video Bitrate &amp; File Size Solver</h2>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="space-y-1">
                <span className="text-muted">Video (Mbps)</span>
                <input value={bitrateMbps} onChange={(e) => setBitrateMbps(e.target.value)} className="ob-input w-full px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-muted">Audio (kbps)</span>
                <input value={audioKbps} onChange={(e) => setAudioKbps(e.target.value)} className="ob-input w-full px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-muted">Duration (sec)</span>
                <input value={durationSec} onChange={(e) => setDurationSec(e.target.value)} className="ob-input w-full px-2.5 py-1.5 font-mono" />
              </label>
            </div>
            <div className="p-4 rounded-xl bg-accent-soft border border-accent/40 text-center">
              <div className="text-xs text-accent">Estimated Output File Size</div>
              <div className="text-2xl font-bold font-mono text-accent mt-1">
                {estimatedSizeGb >= 1 ? `${estimatedSizeGb.toFixed(2)} GB` : `${(estimatedSizeGb * 1000).toFixed(1)} MB`}
              </div>
            </div>
          </div>

          <div className="ob-card p-5 space-y-3">
            <h2 className="text-base font-semibold text-ink">Aspect Ratio &amp; Resolution Scaler</h2>
            <div className="flex flex-wrap gap-1.5">
              {[
                ['4K 16:9', 3840, 2160],
                ['1080p', 1920, 1080],
                ['Vertical 9:16', 1080, 1920],
                ['Ultrawide 21:9', 3440, 1440],
                ['Square 1:1', 1080, 1080],
              ].map(([label, w, h]) => (
                <button
                  key={String(label)}
                  type="button"
                  onClick={() => {
                    setAspectW(String(w));
                    setAspectH(String(h));
                  }}
                  className="ob-btn-ghost px-2 py-0.5 text-[11px]"
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="space-y-1">
                <span className="text-muted">Width</span>
                <input value={aspectW} onChange={(e) => setAspectW(e.target.value)} className="ob-input w-full px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-muted">Height</span>
                <input value={aspectH} onChange={(e) => setAspectH(e.target.value)} className="ob-input w-full px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-muted">Scale Width</span>
                <input value={scaleTargetW} onChange={(e) => setScaleTargetW(e.target.value)} className="ob-input w-full px-2.5 py-1.5 font-mono" />
              </label>
            </div>
            <div className="ob-card-elevated p-3 flex justify-between text-xs font-mono">
              <span>Ratio: <strong className="text-primary">{aspectInfo.ratio}</strong> ({aspectInfo.decimal})</span>
              <span>Scaled: <strong className="text-accent">{aspectInfo.scaled}</strong></span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: IPv4 SUBNET, DNS & TCP PING */}
      {tab === 'subnet' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="ob-card p-5 space-y-4">
            <h2 className="text-base font-semibold text-ink">IPv4 CIDR Subnet Calculator</h2>
            <div className="flex items-center gap-2">
              <input value={cidrIp} onChange={(e) => setCidrIp(e.target.value)} className="ob-input flex-1 px-3 py-2 font-mono text-sm" placeholder="192.168.1.42" />
              <span className="text-subtle font-mono">/</span>
              <input
                type="number"
                min={0}
                max={32}
                value={cidrPrefix}
                onChange={(e) => setCidrPrefix(Math.max(0, Math.min(32, Number(e.target.value) || 0)))}
                className="ob-input w-16 px-2 py-2 font-mono text-sm"
              />
            </div>
            <input type="range" min={0} max={32} value={cidrPrefix} onChange={(e) => setCidrPrefix(Number(e.target.value))} className="w-full" />
            {subnetInfo ? (
              <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                {[
                  ['Netmask', subnetInfo.mask],
                  ['Wildcard', subnetInfo.wildcard],
                  ['Network', subnetInfo.network],
                  ['Broadcast', subnetInfo.broadcast],
                  ['Usable Range', subnetInfo.range],
                  ['Usable Hosts', subnetInfo.usableHosts.toLocaleString()],
                ].map(([k, v]) => (
                  <div key={k} className="ob-card-elevated p-2.5">
                    <div className="text-[10px] text-subtle font-sans">{k}</div>
                    <div className="text-ink mt-0.5">{v}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-danger">Enter a valid IPv4 address.</div>
            )}

            <div className="pt-2 border-t border-border space-y-1.5">
              <div className="text-xs font-semibold text-muted flex items-center gap-1.5">
                <HardDrive className="w-3.5 h-3.5" /> Local IPv4 Interfaces
              </div>
              {lanInterfaces.map((i, idx) => (
                <div key={idx} className="flex justify-between text-[11px] font-mono px-2.5 py-1.5 rounded bg-canvas border border-border">
                  <span className="text-muted truncate">{i.name}</span>
                  <span className="text-accent">{i.address}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="ob-card p-5 space-y-4">
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <Globe className="w-4 h-4 text-primary" /> DNS Lookup &amp; TCP Port Ping
            </h2>
            <div className="flex gap-2">
              <input value={diagHost} onChange={(e) => setDiagHost(e.target.value)} className="ob-input flex-1 px-3 py-2 font-mono text-xs" placeholder="Host or domain (e.g. 1.1.1.1 or example.com)" />
              <input value={diagPort} onChange={(e) => setDiagPort(e.target.value)} className="ob-input w-20 px-2 py-2 font-mono text-xs" placeholder="Port" />
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={diagBusy} onClick={runTcpPing} className="ob-btn-primary px-3.5 py-1.5 text-xs">
                TCP Port Ping
              </button>
              <button type="button" disabled={diagBusy} onClick={runDnsLookup} className="ob-btn-accent px-3.5 py-1.5 text-xs">
                DNS Lookup
              </button>
            </div>
            {pingResult && (
              <div className={`p-3 rounded-lg border text-xs font-mono ${pingResult.open ? 'bg-accent-soft border-accent/40 text-accent' : 'bg-danger/10 border-danger/40 text-danger'}`}>
                {pingResult.open
                  ? `OPEN · ${diagHost}:${diagPort} (${pingResult.resolvedIp || diagHost}) · ${pingResult.latencyMs}ms`
                  : `CLOSED / UNREACHABLE · ${pingResult.error || 'Connection refused'}`}
              </div>
            )}
            {dnsRecords && (
              <div className="space-y-2">
                <div className="text-[11px] text-muted">{dnsMeta}</div>
                {Object.entries(dnsRecords).map(([type, vals]) => (
                  <div key={type} className="p-2.5 rounded-lg bg-canvas border border-border text-xs font-mono">
                    <div className="text-primary font-semibold mb-1">{type}</div>
                    {vals.map((v, i) => (
                      <div key={i} className="text-ink break-all">{v}</div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
