import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CalendarClock,
  Check,
  Code2,
  Copy,
  Database,
  Download,
  FileDiff,
  FolderOpen,
  KeyRound,
  ListOrdered,
  Regex,
  Table2,
  Trash2,
} from 'lucide-react';
import yaml from 'js-yaml';
import Papa from 'papaparse';
import { diffLines, diffWords } from 'diff';
import type { ViewProps } from '../App';
import { getApi, hasElectronApi } from '../lib/api';

type DevTab = 'data' | 'regex' | 'diff' | 'case' | 'encode' | 'cron' | 'csvsql';
type DataFormat = 'json' | 'yaml' | 'xml' | 'toml' | 'csv';

const SAMPLE_JSON = `{
  "project": "OmniBox Offline Studio",
  "version": "1.4.0",
  "status": "ready",
  "features": [
    "JSON / YAML / XML / TOML / CSV Converter",
    "Regex Live Tester",
    "Offline Code Diff"
  ],
  "settings": {
    "engine": "Local Node Runtime",
    "offline_mode": true,
    "workers": 4
  },
  "tools_count": 276
}`;

const REGEX_PRESETS: Array<{ label: string; pattern: string; flags: string }> = [
  { label: 'Email', pattern: '[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}', flags: 'g' },
  { label: 'URL', pattern: 'https?:\\/\\/[^\\s/$.?#].[^\\s]*', flags: 'gi' },
  { label: 'IPv4', pattern: '\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', flags: 'g' },
  { label: 'ISO Date', pattern: '\\b(\\d{4})-(\\d{2})-(\\d{2})\\b', flags: 'g' },
  { label: 'Hex Color', pattern: '#(?:[0-9a-fA-F]{3}){1,2}\\b', flags: 'g' },
  { label: 'UUID', pattern: '\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b', flags: 'gi' },
];

// ── Pure TS XML helpers ────────────────────────────────────────────────────
function xmlNodeToValue(node: Element): unknown {
  const children = Array.from(node.children);
  const attrs: Record<string, string> = {};
  for (const attr of Array.from(node.attributes)) {
    attrs[`@${attr.name}`] = attr.value;
  }
  if (children.length === 0) {
    const text = (node.textContent ?? '').trim();
    const coerced: unknown =
      text === 'true'
        ? true
        : text === 'false'
          ? false
          : text !== '' && !Number.isNaN(Number(text)) && /^-?\d+(\.\d+)?$/.test(text)
            ? Number(text)
            : text;
    if (Object.keys(attrs).length === 0) return coerced;
    return { ...attrs, '#text': coerced };
  }
  const obj: Record<string, unknown> = { ...attrs };
  for (const child of children) {
    const val = xmlNodeToValue(child);
    if (child.tagName in obj) {
      const prev = obj[child.tagName];
      obj[child.tagName] = Array.isArray(prev) ? [...prev, val] : [prev, val];
    } else {
      obj[child.tagName] = val;
    }
  }
  return obj;
}

function parseXml(src: string): unknown {
  const parser = new DOMParser();
  const doc = parser.parseFromString(src, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) {
    throw new Error(`XML parse error: ${err.textContent?.split('\n')[0] || 'Malformed XML'}`);
  }
  const root = doc.documentElement;
  return { [root.tagName]: xmlNodeToValue(root) };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toXml(value: unknown, tagName = 'root', indent = 0): string {
  const pad = '  '.repeat(indent);
  const safeTag = tagName.replace(/[^a-zA-Z0-9_.-]/g, '_');
  if (value === null || value === undefined) return `${pad}<${safeTag} />`;
  if (Array.isArray(value)) {
    return value.map((item) => toXml(item, safeTag === 'root' ? 'item' : safeTag, indent)).join('\n');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return `${pad}<${safeTag} />`;
    const body = entries.map(([k, v]) => toXml(v, k, indent + 1)).join('\n');
    return `${pad}<${safeTag}>\n${body}\n${pad}</${safeTag}>`;
  }
  return `${pad}<${safeTag}>${escapeXml(String(value))}</${safeTag}>`;
}

function formatXmlString(src: string, minify = false): string {
  if (minify) {
    return src.replace(/>\s+</g, '><').trim();
  }
  const cleaned = src.replace(/>\s+</g, '><').trim();
  const tokens = cleaned.replace(/(>)(<)(\/*)/g, '$1\n$2$3').split('\n');
  let depth = 0;
  return tokens
    .map((tok) => {
      let line = tok.trim();
      if (!line) return '';
      if (/^<\//.test(line)) depth = Math.max(0, depth - 1);
      const out = `${'  '.repeat(depth)}${line}`;
      if (/^<[^!?/][^>]*[^/]>$/.test(line) && !/<\/[^>]+>$/.test(line)) depth++;
      return out;
    })
    .filter(Boolean)
    .join('\n');
}

// ── Pure TS TOML parser & serializer ───────────────────────────────────────
function parseTomlValue(raw: string): unknown {
  const v = raw.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+$/.test(v)) return parseInt(v, 10);
  if (/^-?\d+\.\d+$/.test(v)) return parseFloat(v);
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    let cur = '';
    let inQuote: string | null = null;
    let depth = 0;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (inQuote) {
        cur += ch;
        if (ch === inQuote && inner[i - 1] !== '\\') inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
        cur += ch;
      } else if (ch === '[') {
        depth++;
        cur += ch;
      } else if (ch === ']') {
        depth--;
        cur += ch;
      } else if (ch === ',' && depth === 0) {
        items.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) items.push(cur);
    return items.map((it) => parseTomlValue(it));
  }
  return v;
}

function parseToml(src: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current = root;
  const lines = src.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    // Strip trailing inline comments outside quotes
    let inQ: string | null = null;
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (inQ) {
        if (ch === inQ && line[j - 1] !== '\\') inQ = null;
      } else if (ch === '"' || ch === "'") {
        inQ = ch;
      } else if (ch === '#') {
        line = line.slice(0, j).trim();
        break;
      }
    }
    if (!line) continue;

    if (line.startsWith('[') && line.endsWith(']')) {
      const section = line.slice(1, -1).trim();
      const parts = section.split('.').map((p) => p.trim().replace(/^["']|["']$/g, ''));
      let ptr = root;
      for (const p of parts) {
        if (!(p in ptr) || typeof ptr[p] !== 'object' || ptr[p] === null || Array.isArray(ptr[p])) {
          ptr[p] = {};
        }
        ptr = ptr[p] as Record<string, unknown>;
      }
      current = ptr;
      continue;
    }

    const eq = line.indexOf('=');
    if (eq <= 0) throw new Error(`TOML syntax error on line ${i + 1}: "${line}"`);
    const key = line.slice(0, eq).trim().replace(/^["']|["']$/g, '');
    const val = line.slice(eq + 1).trim();
    current[key] = parseTomlValue(val);
  }
  return root;
}

function formatTomlValue(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v === null || v === undefined) return '""';
  if (Array.isArray(v)) return `[${v.map(formatTomlValue).join(', ')}]`;
  return JSON.stringify(v);
}

function toToml(data: unknown): string {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return `value = ${formatTomlValue(data)}`;
  }
  const obj = data as Record<string, unknown>;
  const lines: string[] = [];
  const tables: Array<[string, Record<string, unknown>]> = [];

  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      tables.push([k, v as Record<string, unknown>]);
    } else {
      lines.push(`${k} = ${formatTomlValue(v)}`);
    }
  }

  const writeTable = (prefix: string, tbl: Record<string, unknown>) => {
    const scalars: string[] = [];
    const nested: Array<[string, Record<string, unknown>]> = [];
    for (const [k, v] of Object.entries(tbl)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        nested.push([`${prefix}.${k}`, v as Record<string, unknown>]);
      } else {
        scalars.push(`${k} = ${formatTomlValue(v)}`);
      }
    }
    if (scalars.length > 0 || nested.length === 0) {
      if (lines.length > 0) lines.push('');
      lines.push(`[${prefix}]`);
      lines.push(...scalars);
    }
    for (const [np, nt] of nested) writeTable(np, nt);
  };

  for (const [tk, tv] of tables) writeTable(tk, tv);
  return lines.join('\n');
}

function parseData(text: string, fmt: DataFormat): unknown {
  if (!text.trim()) throw new Error('Input is empty.');
  switch (fmt) {
    case 'json':
      return JSON.parse(text);
    case 'yaml':
      return yaml.load(text);
    case 'xml':
      return parseXml(text);
    case 'toml':
      return parseToml(text);
    case 'csv': {
      const parsed = Papa.parse<Record<string, string>>(text.trim(), {
        header: true,
        skipEmptyLines: true,
        dynamicTyping: true,
      });
      if (parsed.errors.length > 0) {
        throw new Error(`CSV error: ${parsed.errors[0].message}`);
      }
      return parsed.data;
    }
  }
}

function serializeData(value: unknown, fmt: DataFormat, minify = false): string {
  switch (fmt) {
    case 'json':
      return JSON.stringify(value, null, minify ? 0 : 2);
    case 'yaml':
      return yaml.dump(value, { indent: 2, lineWidth: 100, noRefs: true });
    case 'xml': {
      const body =
        value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 1
          ? toXml(Object.values(value as Record<string, unknown>)[0], Object.keys(value as Record<string, unknown>)[0], 0)
          : toXml(value, 'root', 0);
      return minify ? formatXmlString(body, true) : body;
    }
    case 'toml':
      return toToml(value);
    case 'csv': {
      const rows = Array.isArray(value)
        ? value
        : value && typeof value === 'object'
          ? [value]
          : [{ value }];
      return Papa.unparse(rows as object[]);
    }
  }
}

// ── SQL Formatter ──────────────────────────────────────────────────────────
const SQL_NEWLINE_KW = [
  'SELECT', 'FROM', 'WHERE', 'LEFT OUTER JOIN', 'RIGHT OUTER JOIN', 'FULL OUTER JOIN',
  'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'CROSS JOIN', 'JOIN', 'ON',
  'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION ALL', 'UNION',
  'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM',
];
const SQL_UPPER_KW = new Set([
  'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'AS', 'DISTINCT',
  'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'FULL', 'ON', 'GROUP', 'BY',
  'ORDER', 'ASC', 'DESC', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'ALL', 'CASE', 'WHEN',
  'THEN', 'ELSE', 'END', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'INSERT', 'INTO',
  'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'DROP', 'ALTER', 'LIKE',
  'BETWEEN', 'EXISTS', 'TRUE', 'FALSE',
]);

function formatSql(sql: string, minify = false): string {
  const collapsed = sql.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (minify) return collapsed;

  let out = collapsed.replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g, (m) =>
    SQL_UPPER_KW.has(m.toUpperCase()) ? m.toUpperCase() : m,
  );
  for (const kw of SQL_NEWLINE_KW) {
    const re = new RegExp(`\\s+\\b${kw.replace(/ /g, '\\s+')}\\b`, 'gi');
    out = out.replace(re, `\n${kw}`);
  }
  out = out.replace(/\s+\b(AND|OR)\b/g, '\n  $1');
  out = out.replace(/,\s*/g, ',\n  ');
  // Undo excessive indent inside simple function calls (heuristic)
  return out.trim();
}

// ── Cron Parser & Next Runs ────────────────────────────────────────────────
function expandCronField(field: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rangePart, stepStr] = trimmed.split('/');
    const step = stepStr ? Math.max(1, parseInt(stepStr, 10) || 1) : 1;
    let start = min;
    let end = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map((n) => parseInt(n, 10));
        start = Number.isNaN(a) ? min : Math.max(min, a);
        end = Number.isNaN(b) ? max : Math.min(max, b);
      } else {
        const n = parseInt(rangePart, 10);
        if (Number.isNaN(n)) return [];
        start = n;
        end = stepStr ? max : n;
      }
    }
    for (let v = start; v <= end; v += step) values.add(v);
  }
  return Array.from(values).sort((a, b) => a - b);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describeCron(expr: string): { valid: boolean; summary: string; nextRuns: string[]; error?: string } {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    return { valid: false, summary: '', nextRuns: [], error: 'Enter exactly 5 space-separated fields (min hour dom mon dow).' };
  }
  const [mF, hF, domF, monF, dowF] = parts;
  const mins = expandCronField(mF, 0, 59);
  const hrs = expandCronField(hF, 0, 23);
  const doms = expandCronField(domF, 1, 31);
  const mons = expandCronField(monF, 1, 12);
  const dows = expandCronField(dowF, 0, 6);
  if (!mins.length || !hrs.length || !doms.length || !mons.length || !dows.length) {
    return { valid: false, summary: '', nextRuns: [], error: 'One or more cron fields contain invalid values.' };
  }

  const descParts: string[] = [];
  if (mF === '*' && hF === '*') descParts.push('Every minute');
  else if (mF.startsWith('*/')) descParts.push(`Every ${mF.slice(2)} minutes`);
  else if (hF.startsWith('*/')) descParts.push(`At minute ${mins.join(', ')}, every ${hF.slice(2)} hours`);
  else descParts.push(`At ${hrs.map((h) => String(h).padStart(2, '0')).join(', ')}:${mins.map((m) => String(m).padStart(2, '0')).join(', ')}`);

  if (domF !== '*') descParts.push(`on day ${domF} of the month`);
  if (monF !== '*') descParts.push(`in month ${monF}`);
  if (dowF !== '*') descParts.push(`on ${dows.map((d) => WEEKDAYS[d] ?? d).join(', ')}`);

  const mSet = new Set(mins);
  const hSet = new Set(hrs);
  const domSet = new Set(doms);
  const monSet = new Set(mons);
  const dowSet = new Set(dows);

  const nextRuns: string[] = [];
  const cursor = new Date();
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  const maxIter = 525600; // 1 year of minutes
  for (let i = 0; i < maxIter && nextRuns.length < 5; i++) {
    if (
      monSet.has(cursor.getMonth() + 1) &&
      domSet.has(cursor.getDate()) &&
      dowSet.has(cursor.getDay()) &&
      hSet.has(cursor.getHours()) &&
      mSet.has(cursor.getMinutes())
    ) {
      nextRuns.push(cursor.toLocaleString());
    }
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return { valid: true, summary: descParts.join(' '), nextRuns };
}

// ── Text case helpers ──────────────────────────────────────────────────────
function splitWords(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function toBase64Utf8(str: string, urlSafe = false): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin);
  return urlSafe ? b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : b64;
}

function fromBase64Utf8(b64: string): string {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '=');
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function decodeJwtPart(segment: string): Record<string, unknown> {
  return JSON.parse(fromBase64Utf8(segment)) as Record<string, unknown>;
}

// ── Reusable Line-Numbered Editor ──────────────────────────────────────────
const LineEditor: React.FC<{
  value: string;
  onChange?: (val: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  className?: string;
}> = ({ value, onChange, readOnly, placeholder, className = 'h-[310px]' }) => {
  const lines = useMemo(() => Math.max(1, value.split('\n').length), [value]);
  return (
    <div className={`flex bg-canvas border border-border rounded-lg overflow-hidden ${className}`}>
      <div
        aria-hidden
        className="w-10 shrink-0 py-3 px-2 text-right font-mono text-[11px] leading-[1.55] text-subtle select-none bg-elevated/40 border-r border-border overflow-hidden"
      >
        {Array.from({ length: Math.min(lines, 500) }, (_, i) => (
          <div key={i}>{i + 1}</div>
        ))}
      </div>
      <textarea
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        readOnly={readOnly}
        spellCheck={false}
        placeholder={placeholder}
        className="flex-1 min-w-0 bg-transparent p-3 font-mono text-[12px] leading-[1.55] text-ink outline-none resize-none overflow-auto"
      />
    </div>
  );
};

export const DevToolsView: React.FC<ViewProps> = ({ subTool }) => {
  const initialTab = useMemo<DevTab>(() => {
    const s = (subTool ?? '').toLowerCase();
    if (s.includes('regex')) return 'regex';
    if (s.includes('diff')) return 'diff';
    if (s.includes('case') || s.includes('word') || s.includes('sort') || s.includes('trim') || s.includes('slug')) return 'case';
    if (s.includes('base64') || s.includes('url') || s.includes('jwt') || s.includes('html-entity') || s.includes('escape')) return 'encode';
    if (s.includes('cron') || s.includes('epoch') || s.includes('unix') || s.includes('timestamp')) return 'cron';
    if (s.includes('sql') || s.includes('csv-table')) return 'csvsql';
    return 'data';
  }, [subTool]);

  const [tab, setTab] = useState<DevTab>(initialTab);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (hasElectronApi()) await getApi().clipboard.writeText(text);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
  };

  const downloadText = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ── Data Converter state ─────────────────────────────────────────────────
  const [inFmt, setInFmt] = useState<DataFormat>('json');
  const [outFmt, setOutFmt] = useState<DataFormat>('yaml');
  const [dataInput, setDataInput] = useState<string>(SAMPLE_JSON);
  const [minifyOut, setMinifyOut] = useState(false);

  const dataResult = useMemo(() => {
    try {
      const parsed = parseData(dataInput, inFmt);
      const output = serializeData(parsed, outFmt, minifyOut);
      return { ok: true, output, error: '' };
    } catch (err) {
      return { ok: false, output: '', error: err instanceof Error ? err.message : String(err) };
    }
  }, [dataInput, inFmt, outFmt, minifyOut]);

  const inputBytes = useMemo(() => new Blob([dataInput]).size, [dataInput]);

  // ── Regex state ──────────────────────────────────────────────────────────
  const [regexPattern, setRegexPattern] = useState('[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}');
  const [regexFlags, setRegexFlags] = useState('g');
  const [regexSample, setRegexSample] = useState(
    'Contact support: user@example.com, dev_tools@omnibox.local or admin@studio.org\nDocs: https://omnibox.local/docs  Date: 2026-12-25',
  );
  const [regexReplace, setRegexReplace] = useState('[$&]');

  const regexInfo = useMemo(() => {
    try {
      const effectiveFlags = regexFlags.includes('g') ? regexFlags : regexFlags;
      const re = new RegExp(regexPattern, effectiveFlags);
      const matches: Array<{ index: number; text: string; groups: string[] }> = [];
      if (regexPattern) {
        if (effectiveFlags.includes('g')) {
          let m: RegExpExecArray | null;
          let guard = 0;
          while ((m = re.exec(regexSample)) !== null && guard < 500) {
            matches.push({ index: m.index, text: m[0], groups: m.slice(1).map((g) => g ?? '') });
            if (m[0].length === 0) re.lastIndex++;
            guard++;
          }
        } else {
          const m = re.exec(regexSample);
          if (m) matches.push({ index: m.index, text: m[0], groups: m.slice(1).map((g) => g ?? '') });
        }
      }
      const replaced = regexPattern ? regexSample.replace(re, regexReplace) : regexSample;
      return { valid: true, matches, replaced, error: '' };
    } catch (err) {
      return { valid: false, matches: [], replaced: '', error: err instanceof Error ? err.message : String(err) };
    }
  }, [regexPattern, regexFlags, regexSample, regexReplace]);

  const highlightedRegex = useMemo(() => {
    if (!regexInfo.valid || !regexInfo.matches.length) return regexSample;
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    regexInfo.matches.forEach((m, i) => {
      if (m.index < cursor) return;
      if (m.index > cursor) nodes.push(<span key={`t-${i}`}>{regexSample.slice(cursor, m.index)}</span>);
      nodes.push(
        <mark
          key={`m-${i}`}
          className="px-0.5 rounded bg-accent/25 text-ink border border-accent/50"
        >
          {m.text}
        </mark>,
      );
      cursor = m.index + m.text.length;
    });
    if (cursor < regexSample.length) nodes.push(<span key="end">{regexSample.slice(cursor)}</span>);
    return nodes;
  }, [regexInfo, regexSample]);

  // ── Diff state ───────────────────────────────────────────────────────────
  const [diffA, setDiffA] = useState(
    'server:\n  host: 127.0.0.1\n  port: 8080\n  cache: false\n  retries: 2\n  mode: dev',
  );
  const [diffB, setDiffB] = useState(
    'server:\n  host: 0.0.0.0\n  port: 48292\n  cache: true\n  retries: 3\n  mode: offline\n  pin: enabled',
  );
  const [diffMode, setDiffMode] = useState<'unified' | 'side'>('side');
  const [diffIgnoreWs, setDiffIgnoreWs] = useState(false);
  const [diffIgnoreCase, setDiffIgnoreCase] = useState(false);

  const diffResult = useMemo(() => {
    const a = diffIgnoreCase ? diffA.toLowerCase() : diffA;
    const b = diffIgnoreCase ? diffB.toLowerCase() : diffB;
    const parts = diffLines(a, b, { ignoreWhitespace: diffIgnoreWs });
    let added = 0;
    let removed = 0;
    for (const p of parts) {
      const cnt = p.value.split('\n').filter((_, i, arr) => i < arr.length - 1 || p.value.slice(-1) !== '\n').length;
      if (p.added) added += cnt;
      else if (p.removed) removed += cnt;
    }
    const wordParts = diffWords(a, b);
    return { parts, wordParts, added, removed };
  }, [diffA, diffB, diffIgnoreWs, diffIgnoreCase]);

  // ── Case & List state ────────────────────────────────────────────────────
  const [caseText, setCaseText] = useState(
    'omni box offline toolkit\nvideo compressor\njson yaml converter\nvideo compressor\nregex live tester\naes 256 vault',
  );
  const [wrapPrefix, setWrapPrefix] = useState('"');
  const [wrapSuffix, setWrapSuffix] = useState('",');

  const textStats = useMemo(() => {
    const words = caseText.trim() ? caseText.trim().split(/\s+/) : [];
    const lines = caseText ? caseText.split(/\r?\n/) : [];
    const freq = new Map<string, number>();
    for (const w of words) {
      const k = w.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (k) freq.set(k, (freq.get(k) ?? 0) + 1);
    }
    const topWords = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    return {
      chars: caseText.length,
      noSpace: caseText.replace(/\s+/g, '').length,
      words: words.length,
      lines: lines.length,
      topWords,
    };
  }, [caseText]);

  // ── Encoders & JWT state ─────────────────────────────────────────────────
  const [encodeMode, setEncodeMode] = useState<'base64' | 'url' | 'html' | 'hex' | 'jwt'>('base64');
  const [encInput, setEncInput] = useState('OmniBox 100% Offline Toolkit');
  const [urlSafeB64, setUrlSafeB64] = useState(false);
  const [jwtInput, setJwtInput] = useState(
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJvbW5pYm94LWxvY2FsIiwibmFtZSI6IkxvY2FsIFVzZXIiLCJpYXQiOjE3MzUxMDQwMDAsImV4cCI6MTg5MzQ1NjAwMH0.signature-placeholder',
  );

  const encComputed = useMemo(() => {
    try {
      if (encodeMode === 'base64') {
        const encoded = toBase64Utf8(encInput, urlSafeB64);
        let decoded = '';
        try {
          decoded = fromBase64Utf8(encInput);
        } catch {
          decoded = 'Not valid Base64 input';
        }
        return { encoded, decoded, error: '' };
      }
      if (encodeMode === 'url') {
        return {
          encoded: encodeURIComponent(encInput),
          decoded: decodeURIComponent(encInput),
          error: '',
        };
      }
      if (encodeMode === 'html') {
        const el = document.createElement('textarea');
        const encoded = encInput
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
        el.innerHTML = encInput;
        return { encoded, decoded: el.value, error: '' };
      }
      if (encodeMode === 'hex') {
        const bytes = new TextEncoder().encode(encInput);
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');
        const bin = Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join(' ');
        let ascii = '';
        try {
          const clean = encInput.replace(/\s+/g, '');
          if (/^[0-9a-fA-F]+$/.test(clean) && clean.length % 2 === 0) {
            const arr = new Uint8Array(clean.length / 2);
            for (let i = 0; i < arr.length; i++) arr[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
            ascii = new TextDecoder().decode(arr);
          } else {
            ascii = 'Paste valid hex bytes to decode to ASCII/UTF-8';
          }
        } catch {
          ascii = 'Invalid hex bytes';
        }
        return { encoded: `HEX:\n${hex}\n\nBINARY:\n${bin}`, decoded: ascii, error: '' };
      }
      return { encoded: '', decoded: '', error: '' };
    } catch (err) {
      return { encoded: '', decoded: '', error: err instanceof Error ? err.message : String(err) };
    }
  }, [encodeMode, encInput, urlSafeB64]);

  const jwtDecoded = useMemo(() => {
    const parts = jwtInput.trim().split('.');
    if (parts.length < 2) return { ok: false, error: 'JWT must have header.payload.signature segments.' };
    try {
      const header = decodeJwtPart(parts[0]);
      const payload = decodeJwtPart(parts[1]);
      const exp = typeof payload.exp === 'number' ? payload.exp * 1000 : null;
      const iat = typeof payload.iat === 'number' ? payload.iat * 1000 : null;
      const expired = exp !== null ? exp < Date.now() : null;
      return { ok: true, header, payload, exp, iat, expired, signature: parts[2] ?? '' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid Base64URL JSON in JWT.' };
    }
  }, [jwtInput]);

  // ── Cron & Epoch state ───────────────────────────────────────────────────
  const [cronExpr, setCronExpr] = useState('*/15 9-17 * * 1-5');
  const [epochInput, setEpochInput] = useState(() => String(Math.floor(Date.now() / 1000)));
  const [isoInput, setIsoInput] = useState(() => new Date().toISOString().slice(0, 19));

  const cronInfo = useMemo(() => describeCron(cronExpr), [cronExpr]);
  const epochParsed = useMemo(() => {
    const num = Number(epochInput.trim());
    if (!Number.isFinite(num)) return null;
    const ms = Math.abs(num) > 1e12 ? num : num * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    return {
      isMs: Math.abs(num) > 1e12,
      iso: d.toISOString(),
      utc: d.toUTCString(),
      local: d.toLocaleString(),
    };
  }, [epochInput]);

  const isoToEpoch = useMemo(() => {
    const d = new Date(isoInput);
    if (Number.isNaN(d.getTime())) return null;
    return { seconds: Math.floor(d.getTime() / 1000), ms: d.getTime() };
  }, [isoInput]);

  // ── CSV & SQL state ──────────────────────────────────────────────────────
  const [csvText, setCsvText] = useState(
    'Name,Role,City,Status\n  Alice ,Engineer,Bengaluru,Active\nBob,Designer,London,Active\nAlice,Engineer,Bengaluru,Active\nCharlie,Ops,Berlin,Paused',
  );
  const [sqlText, setSqlText] = useState(
    "select id, name, email, created_at from users inner join orders on users.id = orders.user_id where status = 'active' and total > 100 group by id order by created_at desc limit 50",
  );

  const csvMatrix = useMemo(() => {
    const parsed = Papa.parse<string[]>(csvText.trim(), { skipEmptyLines: true });
    return parsed.data ?? [];
  }, [csvText]);

  const formattedSql = useMemo(() => formatSql(sqlText, false), [sqlText]);

  const loadFileInto = async (setter: (val: string) => void) => {
    if (!hasElectronApi()) return;
    try {
      const fp = await getApi().dialog.openFile();
      if (!fp) return;
      const txt = await getApi().fs.readText(fp);
      setter(txt);
    } catch {
      // Unreadable/oversized file: keep current text instead of crashing.
    }
  };

  const TABS: Array<{ id: DevTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'data', label: 'JSON / YAML / XML', icon: Code2 },
    { id: 'regex', label: 'Regex Tester', icon: Regex },
    { id: 'diff', label: 'Text Diff', icon: FileDiff },
    { id: 'case', label: 'Case & List Tools', icon: ListOrdered },
    { id: 'encode', label: 'Base64 & JWT', icon: KeyRound },
    { id: 'cron', label: 'Cron & Epoch', icon: CalendarClock },
    { id: 'csvsql', label: 'CSV & SQL', icon: Database },
  ];

  const handleFormatInput = (minify: boolean) => {
    try {
      if (inFmt === 'xml' && !dataInput.trim().startsWith('{')) {
        setDataInput(formatXmlString(dataInput, minify));
        return;
      }
      const parsed = parseData(dataInput, inFmt);
      setDataInput(serializeData(parsed, inFmt, minify));
    } catch {
      // error already shown in validation status
    }
  };

  const handleSwapFormats = () => {
    if (!dataResult.ok) return;
    const prevIn = inFmt;
    setInFmt(outFmt);
    setOutFmt(prevIn);
    setDataInput(dataResult.output);
  };

  const csvClean = () => {
    const rows = csvMatrix.map((r) => r.map((c) => c.trim()));
    const seen = new Set<string>();
    const deduped = rows.filter((r) => {
      const k = JSON.stringify(r);
      if (seen.has(k) || r.every((c) => c === '')) return false;
      seen.add(k);
      return true;
    });
    setCsvText(Papa.unparse(deduped));
  };

  const csvTranspose = () => {
    if (!csvMatrix.length) return;
    const maxCols = Math.max(...csvMatrix.map((r) => r.length));
    const transposed = Array.from({ length: maxCols }, (_, col) =>
      csvMatrix.map((row) => (row[col] ?? '').trim()),
    );
    setCsvText(Papa.unparse(transposed));
  };

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-4">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">Dev &amp; Text Tools Studio</h1>
        <p className="text-xs text-muted mt-0.5">Local offline formatting, conversions, diff, and text utilities</p>
      </div>

      {/* Tab Bar */}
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
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-muted hover:text-ink hover:bg-hover'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: JSON / YAML / XML / TOML / CSV */}
      {tab === 'data' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 xl:grid-cols-[1fr_auto_1fr] gap-3 items-stretch">
            {/* Left Input Pane */}
            <div className="ob-card p-3.5 flex flex-col gap-2.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink uppercase">{inFmt} Input</span>
                    <select
                      value={inFmt}
                      onChange={(e) => setInFmt(e.target.value as DataFormat)}
                      className="ob-input px-2 py-0.5 text-[11px] uppercase"
                    >
                      {(['json', 'yaml', 'xml', 'toml', 'csv'] as DataFormat[]).map((f) => (
                        <option key={f} value={f}>
                          {f.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="text-[11px] text-subtle mt-0.5">
                    {(inputBytes / 1024).toFixed(2)} KB · UTF-8
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMinifyOut(false);
                      handleFormatInput(false);
                    }}
                    className="ob-btn-primary px-2.5 py-1 text-xs font-medium"
                  >
                    Format
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMinifyOut(true);
                      handleFormatInput(true);
                    }}
                    className="ob-btn-ghost px-2.5 py-1 text-xs"
                  >
                    Minify
                  </button>
                  <button
                    type="button"
                    onClick={() => loadFileInto(setDataInput)}
                    className="ob-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1"
                  >
                    <FolderOpen className="w-3 h-3" /> Open
                  </button>
                  <button
                    type="button"
                    onClick={() => setDataInput('')}
                    className="ob-btn-ghost px-2 py-1 text-xs"
                    title="Clear"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <LineEditor value={dataInput} onChange={setDataInput} placeholder="Paste JSON, YAML, XML, TOML, or CSV..." />
            </div>

            {/* Middle Swap Control */}
            <div className="flex xl:flex-col items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleSwapFormats}
                title="Swap input and output"
                className="ob-card-elevated px-3 py-2 text-xs font-medium text-ink hover:border-primary flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 text-primary" />
                {outFmt.toUpperCase()}
              </button>
            </div>

            {/* Right Output Pane */}
            <div className="ob-card p-3.5 flex flex-col gap-2.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-ink">
                    Converted Output ({outFmt.toUpperCase()})
                  </div>
                  <div className={`text-[11px] mt-0.5 flex items-center gap-1 ${dataResult.ok ? 'text-accent' : 'text-danger'}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${dataResult.ok ? 'bg-accent' : 'bg-danger'}`} />
                    {dataResult.ok ? `Valid ${inFmt.toUpperCase()}` : 'Syntax Error'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => copy('data-out', dataResult.output)}
                    disabled={!dataResult.ok}
                    className="ob-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1"
                  >
                    {copiedId === 'data-out' ? <Check className="w-3 h-3 text-accent" /> : <Copy className="w-3 h-3" />}
                    Copy {outFmt.toUpperCase()}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadText(`converted.${outFmt}`, dataResult.output)}
                    disabled={!dataResult.ok}
                    className="ob-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" /> .{outFmt}
                  </button>
                  <select
                    value={outFmt}
                    onChange={(e) => setOutFmt(e.target.value as DataFormat)}
                    className="ob-input px-2 py-1 text-xs uppercase"
                  >
                    {(['yaml', 'json', 'xml', 'toml', 'csv'] as DataFormat[]).map((f) => (
                      <option key={f} value={f}>
                        {f.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {dataResult.ok ? (
                <LineEditor value={dataResult.output} readOnly />
              ) : (
                <div className="h-[310px] rounded-lg border border-danger/40 bg-danger/10 p-4 font-mono text-xs text-danger overflow-auto">
                  {dataResult.error}
                </div>
              )}
            </div>
          </div>

          {/* Bottom 3 quick-access cards (matching Screen 10 mockup) */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {/* Regex quick card */}
            <div className="ob-card p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setTab('regex')}
                  className="text-sm font-semibold text-ink hover:text-primary flex items-center gap-1.5"
                >
                  <Regex className="w-4 h-4 text-primary" />
                  Regex Live Tester
                </button>
                <span className="text-[11px] px-2 py-0.5 rounded bg-accent-soft text-accent font-mono">
                  {regexInfo.matches.length} matches
                </span>
              </div>
              <div className="text-[11px] font-mono text-muted truncate bg-canvas border border-border rounded px-2 py-1">
                /{regexPattern}/{regexFlags}
              </div>
              <div className="text-xs text-muted bg-canvas border border-border rounded p-2 line-clamp-2 font-mono">
                {regexInfo.matches.slice(0, 3).map((m) => m.text).join(', ') || 'No matches'}
              </div>
            </div>

            {/* Diff quick card */}
            <div className="ob-card p-3.5 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-ink flex items-center gap-1.5">
                  <FileDiff className="w-4 h-4 text-primary" />
                  Text &amp; Code Diff
                </span>
                <div className="flex items-center gap-1.5 text-[11px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-accent-soft text-accent">+{diffResult.added} added</span>
                  <span className="px-1.5 py-0.5 rounded bg-danger/15 text-danger">-{diffResult.removed} removed</span>
                </div>
              </div>
              <div className="h-12 rounded bg-canvas border border-border overflow-hidden flex items-center justify-center relative">
                <div className="grid grid-cols-2 w-full h-full opacity-40 px-2 py-1 gap-2 font-mono text-[9px] text-subtle">
                  <div className="truncate">{diffA}</div>
                  <div className="truncate">{diffB}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('diff')}
                  className="absolute ob-btn-ghost bg-elevated px-3 py-1 text-xs font-medium text-ink"
                >
                  Compare Files / Text
                </button>
              </div>
            </div>

            {/* CSV Transpose & Clean quick card */}
            <div className="ob-card p-3.5 flex flex-col justify-between gap-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-ink flex items-center gap-1.5">
                  <Table2 className="w-4 h-4 text-accent" />
                  CSV Transpose &amp; Clean
                </span>
                <span className="text-[11px] text-subtle">CSV ⇄ Table</span>
              </div>
              <div className="border border-dashed border-border-strong rounded-lg p-2.5 text-center space-y-2 bg-canvas/50">
                <div className="text-[11px] text-muted">
                  Transpose rows ⇄ cols · Trim whitespace · Clean duplicates
                </div>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      csvTranspose();
                      setTab('csvsql');
                    }}
                    className="ob-btn-ghost px-2.5 py-1 text-xs"
                  >
                    Transpose
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      csvClean();
                      setTab('csvsql');
                    }}
                    className="ob-btn-primary px-2.5 py-1 text-xs"
                  >
                    Clean Data
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: REGEX TESTER */}
      {tab === 'regex' && (
        <div className="space-y-4">
          <div className="ob-card p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted">Pattern</span>
              <div className="flex-1 min-w-[260px] flex items-center ob-input px-2.5 py-1.5 font-mono text-xs">
                <span className="text-subtle mr-1">/</span>
                <input
                  value={regexPattern}
                  onChange={(e) => setRegexPattern(e.target.value)}
                  className="flex-1 bg-transparent outline-none text-ink"
                  placeholder="Enter regular expression..."
                />
                <span className="text-subtle mx-1">/</span>
                <input
                  value={regexFlags}
                  onChange={(e) => setRegexFlags(e.target.value.replace(/[^gimsuy]/g, ''))}
                  className="w-12 bg-transparent outline-none text-primary"
                  placeholder="g"
                />
              </div>
              {(['g', 'i', 'm', 's', 'u'] as const).map((flag) => {
                const on = regexFlags.includes(flag);
                return (
                  <button
                    key={flag}
                    type="button"
                    onClick={() =>
                      setRegexFlags((prev) => (on ? prev.replace(flag, '') : `${prev}${flag}`))
                    }
                    className={`w-7 h-7 rounded font-mono text-xs font-semibold border transition-colors ${
                      on
                        ? 'bg-primary-soft text-primary border-primary/50'
                        : 'bg-canvas text-subtle border-border hover:text-ink'
                    }`}
                  >
                    {flag}
                  </button>
                );
              })}
              <span className="text-xs font-mono px-2.5 py-1 rounded bg-accent-soft text-accent">
                {regexInfo.valid ? `${regexInfo.matches.length} match(es)` : 'Invalid Regex'}
              </span>
            </div>

            {!regexInfo.valid && (
              <div className="text-xs text-danger font-mono bg-danger/10 border border-danger/40 rounded px-3 py-2">
                {regexInfo.error}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-subtle mr-1">Presets:</span>
              {REGEX_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setRegexPattern(p.pattern);
                    setRegexFlags(p.flags);
                  }}
                  className="ob-btn-ghost px-2 py-0.5 text-[11px]"
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted">Test String</label>
                <textarea
                  value={regexSample}
                  onChange={(e) => setRegexSample(e.target.value)}
                  className="ob-input w-full h-44 p-3 font-mono text-xs leading-relaxed resize-none"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted">Highlighted Matches</label>
                <div className="w-full h-44 p-3 font-mono text-xs leading-relaxed bg-canvas border border-border rounded-lg whitespace-pre-wrap overflow-auto">
                  {highlightedRegex}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted">Replace Pattern</label>
                <input
                  value={regexReplace}
                  onChange={(e) => setRegexReplace(e.target.value)}
                  className="ob-input w-full px-3 py-1.5 font-mono text-xs"
                  placeholder="e.g. [$1]"
                />
                <div className="p-2.5 rounded-lg bg-canvas border border-border font-mono text-xs whitespace-pre-wrap max-h-36 overflow-auto">
                  {regexInfo.replaced}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted">Match &amp; Capture Groups</label>
                <div className="max-h-44 overflow-auto border border-border rounded-lg">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="bg-elevated text-subtle">
                      <tr>
                        <th className="px-2.5 py-1.5">#</th>
                        <th className="px-2.5 py-1.5">Index</th>
                        <th className="px-2.5 py-1.5">Match</th>
                        <th className="px-2.5 py-1.5">Groups</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {regexInfo.matches.slice(0, 60).map((m, idx) => (
                        <tr key={idx}>
                          <td className="px-2.5 py-1 text-subtle">{idx + 1}</td>
                          <td className="px-2.5 py-1 text-subtle">{m.index}</td>
                          <td className="px-2.5 py-1 text-accent">{m.text}</td>
                          <td className="px-2.5 py-1 text-muted">{m.groups.length ? JSON.stringify(m.groups) : '—'}</td>
                        </tr>
                      ))}
                      {!regexInfo.matches.length && (
                        <tr>
                          <td colSpan={4} className="px-3 py-6 text-center text-subtle font-sans">
                            No matches found
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: TEXT & CODE DIFF */}
      {tab === 'diff' && (
        <div className="space-y-4">
          <div className="ob-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono px-2 py-0.5 rounded bg-accent-soft text-accent">
                  +{diffResult.added} added
                </span>
                <span className="text-xs font-mono px-2 py-0.5 rounded bg-danger/15 text-danger">
                  -{diffResult.removed} removed
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={diffIgnoreWs}
                    onChange={(e) => setDiffIgnoreWs(e.target.checked)}
                  />
                  Ignore Whitespace
                </label>
                <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={diffIgnoreCase}
                    onChange={(e) => setDiffIgnoreCase(e.target.checked)}
                  />
                  Ignore Case
                </label>
                <div className="flex rounded-lg border border-border overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setDiffMode('side')}
                    className={`px-2.5 py-1 text-xs ${diffMode === 'side' ? 'bg-primary text-white' : 'text-muted hover:bg-hover'}`}
                  >
                    Side-by-Side
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiffMode('unified')}
                    className={`px-2.5 py-1 text-xs ${diffMode === 'unified' ? 'bg-primary text-white' : 'text-muted hover:bg-hover'}`}
                  >
                    Unified
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted">Original Text (A)</span>
                  <button type="button" onClick={() => loadFileInto(setDiffA)} className="ob-btn-ghost px-2 py-0.5 text-[11px]">
                    Load File
                  </button>
                </div>
                <LineEditor value={diffA} onChange={setDiffA} className="h-44" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted">Modified Text (B)</span>
                  <button type="button" onClick={() => loadFileInto(setDiffB)} className="ob-btn-ghost px-2 py-0.5 text-[11px]">
                    Load File
                  </button>
                </div>
                <LineEditor value={diffB} onChange={setDiffB} className="h-44" />
              </div>
            </div>

            <div className="border border-border rounded-lg overflow-hidden bg-canvas font-mono text-xs max-h-80 overflow-y-auto">
              {diffMode === 'unified' ? (
                <div className="divide-y divide-border/30">
                  {diffResult.parts.map((part, i) => (
                    <pre
                      key={i}
                      className={`px-3 py-1 whitespace-pre-wrap ${
                        part.added
                          ? 'bg-accent/15 text-accent'
                          : part.removed
                            ? 'bg-danger/15 text-danger'
                            : 'text-muted'
                      }`}
                    >
                      {part.value.split('\n').map((ln, j, arr) =>
                        j === arr.length - 1 && ln === '' ? null : (
                          <div key={j}>
                            <span className="inline-block w-4 select-none opacity-70">
                              {part.added ? '+' : part.removed ? '-' : ' '}
                            </span>
                            {ln}
                          </div>
                        ),
                      )}
                    </pre>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-2 divide-x divide-border">
                  <div className="p-2 space-y-0.5">
                    {diffResult.parts
                      .filter((p) => !p.added)
                      .map((p, i) => (
                        <div
                          key={i}
                          className={`px-2 py-0.5 rounded whitespace-pre-wrap ${
                            p.removed ? 'bg-danger/15 text-danger' : 'text-muted'
                          }`}
                        >
                          {p.value}
                        </div>
                      ))}
                  </div>
                  <div className="p-2 space-y-0.5">
                    {diffResult.parts
                      .filter((p) => !p.removed)
                      .map((p, i) => (
                        <div
                          key={i}
                          className={`px-2 py-0.5 rounded whitespace-pre-wrap ${
                            p.added ? 'bg-accent/15 text-accent' : 'text-muted'
                          }`}
                        >
                          {p.value}
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CASE & LIST TOOLS */}
      {tab === 'case' && (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-4">
          <div className="ob-card p-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: 'UPPER', fn: (s: string) => s.toUpperCase() },
                { label: 'lower', fn: (s: string) => s.toLowerCase() },
                {
                  label: 'Title Case',
                  fn: (s: string) => s.replace(/\w\S*/g, (t) => t[0].toUpperCase() + t.slice(1).toLowerCase()),
                },
                {
                  label: 'camelCase',
                  fn: (s: string) =>
                    s
                      .split(/\r?\n/)
                      .map((ln) => {
                        const w = splitWords(ln);
                        return w.map((x, i) => (i === 0 ? x.toLowerCase() : x[0].toUpperCase() + x.slice(1).toLowerCase())).join('');
                      })
                      .join('\n'),
                },
                {
                  label: 'PascalCase',
                  fn: (s: string) =>
                    s
                      .split(/\r?\n/)
                      .map((ln) => splitWords(ln).map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase()).join(''))
                      .join('\n'),
                },
                {
                  label: 'snake_case',
                  fn: (s: string) => s.split(/\r?\n/).map((ln) => splitWords(ln).map((x) => x.toLowerCase()).join('_')).join('\n'),
                },
                {
                  label: 'kebab-case',
                  fn: (s: string) => s.split(/\r?\n/).map((ln) => splitWords(ln).map((x) => x.toLowerCase()).join('-')).join('\n'),
                },
              ].map((b) => (
                <button
                  key={b.label}
                  type="button"
                  onClick={() => setCaseText(b.fn(caseText))}
                  className="ob-btn-primary px-2.5 py-1 text-xs"
                >
                  {b.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCaseText(Array.from(new Set(caseText.split(/\r?\n/))).join('\n'))}
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Dedupe Lines
              </button>
              <button
                type="button"
                onClick={() => setCaseText(caseText.split(/\r?\n/).sort((a, b) => a.localeCompare(b)).join('\n'))}
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Sort A → Z
              </button>
              <button
                type="button"
                onClick={() => setCaseText(caseText.split(/\r?\n/).sort((a, b) => b.localeCompare(a)).join('\n'))}
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Sort Z → A
              </button>
              <button
                type="button"
                onClick={() =>
                  setCaseText(
                    caseText
                      .split(/\r?\n/)
                      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
                      .join('\n'),
                  )
                }
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Natural Sort
              </button>
              <button
                type="button"
                onClick={() => setCaseText(caseText.split(/\r?\n/).sort((a, b) => a.length - b.length).join('\n'))}
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Sort by Length
              </button>
              <button
                type="button"
                onClick={() =>
                  setCaseText(
                    caseText
                      .split(/\r?\n/)
                      .map((l) => l.trim())
                      .filter(Boolean)
                      .join('\n'),
                  )
                }
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Trim &amp; Remove Blanks
              </button>
              <button
                type="button"
                onClick={() => setCaseText(caseText.split(/\r?\n/).reverse().join('\n'))}
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Reverse Lines
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">Wrap each line:</span>
              <input value={wrapPrefix} onChange={(e) => setWrapPrefix(e.target.value)} className="ob-input w-20 px-2 py-1 text-xs font-mono" placeholder="prefix" />
              <input value={wrapSuffix} onChange={(e) => setWrapSuffix(e.target.value)} className="ob-input w-20 px-2 py-1 text-xs font-mono" placeholder="suffix" />
              <button
                type="button"
                onClick={() =>
                  setCaseText(
                    caseText
                      .split(/\r?\n/)
                      .map((l) => `${wrapPrefix}${l}${wrapSuffix}`)
                      .join('\n'),
                  )
                }
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Wrap
              </button>
              <button
                type="button"
                onClick={() =>
                  setCaseText(
                    caseText
                      .split(/\r?\n/)
                      .map((l) => {
                        let out = l;
                        if (wrapPrefix && out.startsWith(wrapPrefix)) out = out.slice(wrapPrefix.length);
                        if (wrapSuffix && out.endsWith(wrapSuffix)) out = out.slice(0, -wrapSuffix.length);
                        return out;
                      })
                      .join('\n'),
                  )
                }
                className="ob-btn-ghost px-2.5 py-1 text-xs"
              >
                Unwrap
              </button>
              <button
                type="button"
                onClick={() => copy('case-copy', caseText)}
                className="ml-auto ob-btn-ghost px-2.5 py-1 text-xs flex items-center gap-1"
              >
                {copiedId === 'case-copy' ? <Check className="w-3 h-3 text-accent" /> : <Copy className="w-3 h-3" />}
                Copy
              </button>
            </div>

            <LineEditor value={caseText} onChange={setCaseText} className="h-72" />
          </div>

          <div className="ob-card p-4 space-y-4">
            <div className="text-sm font-semibold text-ink">Text Telemetry</div>
            <div className="grid grid-cols-2 gap-2">
              {[
                ['Characters', textStats.chars],
                ['No Spaces', textStats.noSpace],
                ['Words', textStats.words],
                ['Lines', textStats.lines],
              ].map(([label, val]) => (
                <div key={String(label)} className="ob-card-elevated p-2.5">
                  <div className="text-[11px] text-subtle">{label}</div>
                  <div className="text-lg font-semibold text-ink font-mono">{val}</div>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <div className="text-xs font-medium text-muted">Top Word Frequency</div>
              {textStats.topWords.map(([word, count]) => (
                <div key={word} className="space-y-0.5">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-ink truncate">{word}</span>
                    <span className="text-accent">{count}</span>
                  </div>
                  <div className="h-1.5 rounded bg-canvas overflow-hidden">
                    <div
                      className="h-full bg-primary rounded"
                      style={{
                        width: `${Math.min(100, (count / (textStats.topWords[0]?.[1] || 1)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: BASE64 & JWT */}
      {tab === 'encode' && (
        <div className="ob-card p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {([
                ['base64', 'Base64'],
                ['url', 'URL Encode'],
                ['html', 'HTML Entities'],
                ['hex', 'Hex / Binary'],
                ['jwt', 'JWT Decoder'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setEncodeMode(id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    encodeMode === id ? 'bg-primary text-white' : 'ob-btn-ghost'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {encodeMode === 'base64' && (
              <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                <input type="checkbox" checked={urlSafeB64} onChange={(e) => setUrlSafeB64(e.target.checked)} />
                URL-Safe (RFC 4648)
              </label>
            )}
          </div>

          {encodeMode === 'jwt' ? (
            <div className="space-y-3">
              <textarea
                value={jwtInput}
                onChange={(e) => setJwtInput(e.target.value)}
                className="ob-input w-full h-24 p-3 font-mono text-xs resize-none"
                placeholder="Paste JWT token (header.payload.signature)..."
              />
              {jwtDecoded.ok ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {jwtDecoded.expired !== null && (
                      <span
                        className={`px-2.5 py-0.5 rounded-full font-medium ${
                          jwtDecoded.expired ? 'bg-danger/15 text-danger' : 'bg-accent-soft text-accent'
                        }`}
                      >
                        {jwtDecoded.expired ? 'Expired Token' : 'Not Expired'}
                      </span>
                    )}
                    {jwtDecoded.iat && <span className="text-muted">Issued: {new Date(jwtDecoded.iat).toLocaleString()}</span>}
                    {jwtDecoded.exp && <span className="text-muted">Expires: {new Date(jwtDecoded.exp).toLocaleString()}</span>}
                    <span className="text-subtle ml-auto">Decoded 100% locally (signature not verified without key)</span>
                  </div>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <div className="text-xs font-medium text-muted">Header</div>
                      <pre className="p-3 rounded-lg bg-canvas border border-border font-mono text-xs text-primary overflow-auto">
                        {JSON.stringify(jwtDecoded.header, null, 2)}
                      </pre>
                    </div>
                    <div className="space-y-1">
                      <div className="text-xs font-medium text-muted">Payload</div>
                      <pre className="p-3 rounded-lg bg-canvas border border-border font-mono text-xs text-accent overflow-auto">
                        {JSON.stringify(jwtDecoded.payload, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-danger font-mono bg-danger/10 border border-danger/30 rounded p-3">
                  {jwtDecoded.error}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="text-xs font-medium text-muted">Input</label>
                <textarea
                  value={encInput}
                  onChange={(e) => setEncInput(e.target.value)}
                  className="ob-input w-full h-28 mt-1 p-3 font-mono text-xs resize-none"
                />
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-muted">Encoded</span>
                    <button type="button" onClick={() => copy('enc-out', encComputed.encoded)} className="ob-btn-ghost px-2 py-0.5 text-[11px]">
                      {copiedId === 'enc-out' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="h-36 p-3 rounded-lg bg-canvas border border-border font-mono text-xs text-accent overflow-auto whitespace-pre-wrap break-all">
                    {encComputed.encoded}
                  </pre>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-muted">Decoded</span>
                    <button type="button" onClick={() => copy('dec-out', encComputed.decoded)} className="ob-btn-ghost px-2 py-0.5 text-[11px]">
                      {copiedId === 'dec-out' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="h-36 p-3 rounded-lg bg-canvas border border-border font-mono text-xs text-ink overflow-auto whitespace-pre-wrap break-all">
                    {encComputed.decoded}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 6: CRON & EPOCH */}
      {tab === 'cron' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="ob-card p-4 space-y-3">
            <div className="text-sm font-semibold text-ink">Cron Expression Explainer</div>
            <input
              value={cronExpr}
              onChange={(e) => setCronExpr(e.target.value)}
              className="ob-input w-full px-3 py-2 font-mono text-sm"
              placeholder="*/15 9-17 * * 1-5"
            />
            <div className="flex flex-wrap gap-1.5">
              {[
                ['Every 5m', '*/5 * * * *'],
                ['Hourly', '0 * * * *'],
                ['Daily 9AM', '0 9 * * *'],
                ['Weekdays 9-5', '*/15 9-17 * * 1-5'],
                ['Sunday 3:30PM', '30 15 * * 0'],
              ].map(([label, expr]) => (
                <button key={label} type="button" onClick={() => setCronExpr(expr)} className="ob-btn-ghost px-2 py-0.5 text-[11px]">
                  {label}
                </button>
              ))}
            </div>
            {cronInfo.valid ? (
              <div className="space-y-2.5">
                <div className="p-3 rounded-lg bg-primary-soft border border-primary/40 text-sm text-ink font-medium">
                  {cronInfo.summary}
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-medium text-muted">Next 5 Scheduled Runs (Local Time)</div>
                  <div className="space-y-1">
                    {cronInfo.nextRuns.map((r, i) => (
                      <div key={i} className="px-3 py-1.5 rounded bg-canvas border border-border font-mono text-xs text-accent">
                        {i + 1}. {r}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded p-3">{cronInfo.error}</div>
            )}
          </div>

          <div className="ob-card p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-ink">Unix Epoch Converter</div>
              <button
                type="button"
                onClick={() => {
                  const now = new Date();
                  setEpochInput(String(Math.floor(now.getTime() / 1000)));
                  setIsoInput(now.toISOString().slice(0, 19));
                }}
                className="ob-btn-primary px-2.5 py-1 text-xs"
              >
                Use Now
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-muted">Epoch Timestamp (seconds or milliseconds)</label>
              <input
                value={epochInput}
                onChange={(e) => setEpochInput(e.target.value)}
                className="ob-input w-full px-3 py-2 font-mono text-sm"
              />
              {epochParsed && (
                <div className="ob-card-elevated p-3 space-y-1 font-mono text-xs">
                  <div><span className="text-subtle">Detected:</span> {epochParsed.isMs ? 'Milliseconds' : 'Seconds'}</div>
                  <div><span className="text-subtle">ISO 8601:</span> <span className="text-accent">{epochParsed.iso}</span></div>
                  <div><span className="text-subtle">UTC:</span> {epochParsed.utc}</div>
                  <div><span className="text-subtle">Local:</span> {epochParsed.local}</div>
                </div>
              )}
            </div>
            <div className="space-y-1.5 pt-2 border-t border-border">
              <label className="text-xs text-muted">Date / Time → Epoch</label>
              <input
                type="datetime-local"
                value={isoInput}
                onChange={(e) => setIsoInput(e.target.value)}
                className="ob-input w-full px-3 py-2 font-mono text-xs"
              />
              {isoToEpoch && (
                <div className="flex gap-3 font-mono text-xs text-muted">
                  <span>Seconds: <strong className="text-ink">{isoToEpoch.seconds}</strong></span>
                  <span>ms: <strong className="text-ink">{isoToEpoch.ms}</strong></span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: CSV & SQL */}
      {tab === 'csvsql' && (
        <div className="space-y-4">
          <div className="ob-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-ink">CSV Transpose &amp; Clean</div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" onClick={csvClean} className="ob-btn-primary px-2.5 py-1 text-xs">
                  Trim &amp; Dedupe
                </button>
                <button type="button" onClick={csvTranspose} className="ob-btn-ghost px-2.5 py-1 text-xs">
                  Transpose Matrix
                </button>
                <button
                  type="button"
                  onClick={() => downloadText('cleaned.csv', csvText)}
                  className="ob-btn-ghost px-2.5 py-1 text-xs"
                >
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const parsed = Papa.parse(csvText.trim(), { header: true, skipEmptyLines: true });
                    downloadText('cleaned.json', JSON.stringify(parsed.data, null, 2));
                  }}
                  className="ob-btn-ghost px-2.5 py-1 text-xs"
                >
                  Export JSON
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <LineEditor value={csvText} onChange={setCsvText} className="h-52" />
              <div className="h-52 overflow-auto border border-border rounded-lg bg-canvas">
                <table className="w-full text-xs text-left font-mono">
                  <thead className="bg-elevated sticky top-0 text-subtle">
                    <tr>
                      {(csvMatrix[0] ?? []).map((cell, i) => (
                        <th key={i} className="px-2.5 py-1.5 border-b border-border">{cell}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/50">
                    {csvMatrix.slice(1).map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-2.5 py-1.5 text-ink">{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="ob-card p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-ink">SQL Formatter</div>
              <div className="flex gap-1.5">
                <button type="button" onClick={() => setSqlText(formatSql(sqlText, true))} className="ob-btn-ghost px-2.5 py-1 text-xs">
                  Minify
                </button>
                <button type="button" onClick={() => copy('sql-out', formattedSql)} className="ob-btn-primary px-2.5 py-1 text-xs">
                  {copiedId === 'sql-out' ? 'Copied' : 'Copy Formatted'}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <LineEditor value={sqlText} onChange={setSqlText} className="h-44" />
              <LineEditor value={formattedSql} readOnly className="h-44" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
