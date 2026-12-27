import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileKey2,
  FileWarning,
  Flame,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Tag,
  Trash2,
  Unlock,
  XCircle,
} from 'lucide-react';
import type { SecurityRequest } from '../../shared/ipc-schema';
import type { ViewProps } from '../App';
import { formatBytes, getApi, hasElectronApi } from '../lib/api';

type SecurityTab = 'vault' | 'password' | 'shred' | 'metadata' | 'hash' | 'keys' | 'stego';
type HashAlgo = 'sha256' | 'sha512' | 'md5' | 'sha1';

interface MetaSummary {
  path: string;
  name: string;
  ext: string;
  sizeBytes: number;
  tagCount: number;
  supported: boolean;
  engine: string;
  tags: Record<string, string>;
  note?: string;
}

function estimateEntropy(pw: string): number {
  if (!pw) return 0;
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 32;
  return pool > 0 ? Math.round(pw.length * Math.log2(pool)) : 0;
}

function strengthLabel(bits: number): { label: string; color: string; segments: number } {
  if (bits < 28) return { label: 'Very Weak', color: 'var(--danger)', segments: 1 };
  if (bits < 48) return { label: 'Weak', color: 'var(--warning)', segments: 2 };
  if (bits < 72) return { label: 'Moderate', color: 'var(--info)', segments: 3 };
  if (bits < 100) return { label: 'Strong', color: 'var(--accent)', segments: 4 };
  return { label: 'Very Strong', color: 'var(--accent)', segments: 5 };
}

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

export const SecurityView: React.FC<ViewProps> = ({ subTool }) => {
  const initialTab = useMemo<SecurityTab>(() => {
    const s = (subTool ?? '').toLowerCase();
    if (s.includes('password') || s.includes('diceware')) return 'password';
    if (s.includes('shred')) return 'shred';
    if (s.includes('metadata') || s.includes('exif')) return 'metadata';
    if (s.includes('hash') || s.includes('checksum') || s.includes('hmac')) return 'hash';
    if (s.includes('key') || s.includes('sign') || s.includes('pgp')) return 'keys';
    if (s.includes('stego')) return 'stego';
    return 'vault';
  }, [subTool]);

  const [tab, setTab] = useState<SecurityTab>(initialTab);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string; outputPath?: string } | null>(null);

  const runSec = (payload: Record<string, unknown>) =>
    getApi().security.run(payload as unknown as SecurityRequest);

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (hasElectronApi()) await getApi().clipboard.writeText(text);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 1500);
  };

  // ── AES-256-GCM Vault State ──────────────────────────────────────────────
  const [vaultPaths, setVaultPaths] = useState<string[]>([]);
  const [vaultPass, setVaultPass] = useState('');
  const [showVaultPass, setShowVaultPass] = useState(false);
  const [shredAfterEncrypt, setShredAfterEncrypt] = useState(false);
  const [textVaultInput, setTextVaultInput] = useState('');
  const [textVaultOutput, setTextVaultOutput] = useState('');

  const vaultEntropy = useMemo(() => estimateEntropy(vaultPass), [vaultPass]);
  const vaultStrength = useMemo(() => strengthLabel(vaultEntropy), [vaultEntropy]);

  const browseVaultFiles = async () => {
    if (!hasElectronApi()) return;
    const files = await getApi().dialog.openFiles({ title: 'Select files to encrypt or decrypt' });
    if (files.length) setVaultPaths((prev) => Array.from(new Set([...prev, ...files])));
  };

  const browseVaultFolder = async () => {
    if (!hasElectronApi()) return;
    const folder = await getApi().dialog.openFolder({ title: 'Select folder to encrypt' });
    if (folder) setVaultPaths((prev) => Array.from(new Set([...prev, folder])));
  };

  const handleVaultOp = async (mode: 'encrypt-file' | 'decrypt-file') => {
    if (!vaultPaths.length) {
      setStatusMsg({ ok: false, text: 'Select at least one file or folder first.' });
      return;
    }
    if (!vaultPass) {
      setStatusMsg({ ok: false, text: 'Enter a master passphrase.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await runSec({
        operation: mode,
        inputPaths: vaultPaths,
        secret: vaultPass,
        shredOriginal: mode === 'encrypt-file' && shredAfterEncrypt,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'Done!' : res.error || 'Operation failed.',
        outputPath: res.outputPath,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleTextVault = async (mode: 'encrypt-text' | 'decrypt-text') => {
    if (!vaultPass || !textVaultInput) return;
    setBusy(true);
    try {
      const res = await runSec({ operation: mode, text: textVaultInput, secret: vaultPass });
      if (res.ok) {
        setTextVaultOutput(res.message || '');
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Text vault failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  // ── Checksum / Hash Verifier State ───────────────────────────────────────
  const [hashFilePath, setHashFilePath] = useState('');
  const [hashFileSize, setHashFileSize] = useState(0);
  const [hashAlgo, setHashAlgo] = useState<HashAlgo>('sha256');
  const [computedHash, setComputedHash] = useState('');
  const [targetHash, setTargetHash] = useState('');
  const [hashTextInput, setHashTextInput] = useState('OmniBox local checksum verification');
  const [textHashes, setTextHashes] = useState<Record<string, string>>({});
  const [hmacSecret, setHmacSecret] = useState('');
  const [hmacResult, setHmacResult] = useState('');

  const computeFileHash = async (fp: string, algo: HashAlgo) => {
    if (!hasElectronApi() || !fp) return;
    setBusy(true);
    try {
      const res = await runSec({ operation: 'hash-file', inputPaths: [fp], algorithm: algo });
      if (res.ok) {
        setComputedHash(res.message || '');
        if (res.sizeBytes) setHashFileSize(res.sizeBytes);
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Hash failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const pickHashFile = async () => {
    if (!hasElectronApi()) return;
    const fp = await getApi().dialog.openFile({ title: 'Select file to checksum' });
    if (!fp) return;
    setHashFilePath(fp);
    await computeFileHash(fp, hashAlgo);
  };

  const hashMatches = useMemo(() => {
    const a = computedHash.trim().toLowerCase();
    const b = targetHash.trim().toLowerCase().replace(/\s+/g, '');
    if (!a || !b) return null;
    return a === b;
  }, [computedHash, targetHash]);

  const computeTextHashes = async () => {
    if (!hasElectronApi()) return;
    const res = await runSec({ operation: 'hash-text', text: hashTextInput, algorithm: hashAlgo });
    if (res.ok && res.meta?.all) {
      setTextHashes(res.meta.all as Record<string, string>);
    }
  };

  const computeHmac = async () => {
    if (!hasElectronApi() || !hmacSecret) return;
    const res = await runSec({
      operation: 'hmac',
      text: hashTextInput,
      secret: hmacSecret,
      algorithm: hashAlgo === 'md5' ? 'sha256' : hashAlgo,
    });
    if (res.ok) setHmacResult(res.message || '');
  };

  // ── Metadata Scrubber State ──────────────────────────────────────────────
  const [metaItems, setMetaItems] = useState<MetaSummary[]>([]);
  const [backupBeforeScrub, setBackupBeforeScrub] = useState(true);

  const inspectMetaFiles = async () => {
    if (!hasElectronApi()) return;
    const files = await getApi().dialog.openFiles({
      title: 'Select images, PDFs, or audio/video files to inspect',
    });
    if (!files.length) return;
    setBusy(true);
    try {
      const res = await runSec({ operation: 'inspect-metadata', inputPaths: files });
      if (res.ok && Array.isArray(res.meta?.summaries)) {
        setMetaItems(res.meta.summaries as MetaSummary[]);
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Metadata inspection failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const scrubAllMeta = async () => {
    if (!metaItems.length || !hasElectronApi()) return;
    setBusy(true);
    try {
      const res = await runSec({
        operation: 'strip-metadata',
        inputPaths: metaItems.map((m) => m.path),
        backupOriginal: backupBeforeScrub,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'Metadata scrubbed.' : res.error || 'Scrub failed.',
      });
      // Re-inspect after scrubbing to show real post-scrub counts
      const refreshed = await runSec({
        operation: 'inspect-metadata',
        inputPaths: metaItems.map((m) => m.path),
      });
      if (refreshed.ok && Array.isArray(refreshed.meta?.summaries)) {
        setMetaItems(refreshed.meta.summaries as MetaSummary[]);
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const totalMetaTags = useMemo(() => metaItems.reduce((s, m) => s + m.tagCount, 0), [metaItems]);

  // ── Password Generator State ─────────────────────────────────────────────
  const [pwMode, setPwMode] = useState<'password' | 'passphrase'>('password');
  const [pwLen, setPwLen] = useState(20);
  const [pwUpper, setPwUpper] = useState(true);
  const [pwLower, setPwLower] = useState(true);
  const [pwNum, setPwNum] = useState(true);
  const [pwSym, setPwSym] = useState(true);
  const [pwNoAmb, setPwNoAmb] = useState(true);
  const [phraseWords, setPhraseWords] = useState(6);
  const [phraseSep, setPhraseSep] = useState('-');
  const [phraseCap, setPhraseCap] = useState(false);
  const [generatedPw, setGeneratedPw] = useState('');
  const [generatedEntropy, setGeneratedEntropy] = useState(0);
  const [pwBatch, setPwBatch] = useState<string[]>([]);

  const generatePassword = async (count = 1) => {
    if (!hasElectronApi()) return;
    const out: string[] = [];
    let lastEntropy = 0;
    for (let i = 0; i < count; i++) {
      const res = await runSec({
        operation: 'password-gen',
        passwordLength: pwLen,
        includeUpper: pwUpper,
        includeLower: pwLower,
        includeNumbers: pwNum,
        includeSymbols: pwSym,
        excludeAmbiguous: pwNoAmb,
        passphraseWords: pwMode === 'passphrase' ? phraseWords : 0,
        separator: phraseSep,
        capitalize: phraseCap,
      });
      if (res.ok && res.message) {
        out.push(res.message);
        lastEntropy = Number(res.meta?.entropyBits ?? estimateEntropy(res.message));
      }
    }
    if (out[0]) {
      setGeneratedPw(out[0]);
      setGeneratedEntropy(lastEntropy);
      setPwBatch(out);
    }
  };

  // ── Shredder State ───────────────────────────────────────────────────────
  const [shredPaths, setShredPaths] = useState<string[]>([]);
  const [shredPasses, setShredPasses] = useState(3);
  const [confirmShredOpen, setConfirmShredOpen] = useState(false);

  const pickShredFiles = async () => {
    if (!hasElectronApi()) return;
    const files = await getApi().dialog.openFiles({ title: 'Select files to permanently shred' });
    if (files.length) setShredPaths((p) => Array.from(new Set([...p, ...files])));
  };

  const executeShred = async () => {
    setConfirmShredOpen(false);
    if (!shredPaths.length || !hasElectronApi()) return;
    setBusy(true);
    try {
      const res = await runSec({
        operation: 'shred-file',
        inputPaths: shredPaths,
        shredPasses,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'Files shredded.' : res.error || 'Shred failed.',
      });
      if (res.ok) setShredPaths([]);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  // ── Keypair & Signing State ──────────────────────────────────────────────
  const [keyType, setKeyType] = useState<'ed25519' | 'rsa'>('ed25519');
  const [rsaBits, setRsaBits] = useState<2048 | 4096>(2048);
  const [pubKeyPem, setPubKeyPem] = useState('');
  const [privKeyPem, setPrivKeyPem] = useState('');
  const [signText, setSignText] = useState('');
  const [signFilePath, setSignFilePath] = useState('');
  const [signatureB64, setSignatureB64] = useState('');
  const [verifyResult, setVerifyResult] = useState<{ valid: boolean; msg: string } | null>(null);

  const generateKeys = async () => {
    if (!hasElectronApi()) return;
    setBusy(true);
    try {
      const res = await runSec({ operation: 'generate-keypair', keyType, rsaBits });
      if (res.ok) {
        setPubKeyPem(String(res.meta?.publicKey ?? ''));
        setPrivKeyPem(String(res.meta?.privateKey ?? ''));
        setStatusMsg({ ok: true, text: res.message || 'Keypair generated.' });
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Keypair generation failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const signData = async () => {
    if (!hasElectronApi() || !privKeyPem) return;
    setBusy(true);
    try {
      const res = await runSec({
        operation: 'sign-file',
        privateKeyPem: privKeyPem,
        inputPaths: signFilePath ? [signFilePath] : [],
        text: signText,
      });
      if (res.ok) {
        setSignatureB64(res.message || '');
        setVerifyResult(null);
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Signing failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const verifySig = async () => {
    if (!hasElectronApi() || !pubKeyPem || !signatureB64) return;
    setBusy(true);
    try {
      const res = await runSec({
        operation: 'verify-signature',
        publicKeyPem: pubKeyPem,
        signatureBase64: signatureB64,
        inputPaths: signFilePath ? [signFilePath] : [],
        text: signText,
      });
      if (res.ok) {
        setVerifyResult({ valid: Boolean(res.meta?.valid), msg: res.message || '' });
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Verification failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  // ── Steganography State ──────────────────────────────────────────────────
  const [stegoImage, setStegoImage] = useState('');
  const [stegoSecret, setStegoSecret] = useState('');
  const [stegoExtracted, setStegoExtracted] = useState('');

  const pickStegoImage = async () => {
    if (!hasElectronApi()) return;
    const fp = await getApi().dialog.openFile({
      title: 'Select cover or stego image',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (fp) setStegoImage(fp);
  };

  const handleStegoHide = async () => {
    if (!stegoImage || !stegoSecret || !hasElectronApi()) return;
    setBusy(true);
    try {
      const res = await runSec({
        operation: 'stego-hide',
        inputPaths: [stegoImage],
        text: stegoSecret,
      });
      setStatusMsg({
        ok: res.ok,
        text: res.ok ? res.message || 'Hidden message embedded.' : res.error || 'Embed failed.',
        outputPath: res.outputPath,
      });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleStegoExtract = async () => {
    if (!stegoImage || !hasElectronApi()) return;
    setBusy(true);
    try {
      const res = await runSec({ operation: 'stego-extract', inputPaths: [stegoImage] });
      if (res.ok) {
        setStegoExtracted(res.message || '');
        setStatusMsg({ ok: true, text: `Extracted hidden message (${res.meta?.bytesLength ?? 0} bytes).` });
      } else {
        setStegoExtracted('');
        setStatusMsg({ ok: false, text: res.error || 'No hidden message found.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const TABS: Array<{ id: SecurityTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'vault', label: 'AES-256 Encryptor', icon: Lock },
    { id: 'password', label: 'Password Generator', icon: KeyRound },
    { id: 'shred', label: 'File Shredder', icon: Flame },
    { id: 'metadata', label: 'Metadata Scrubber', icon: Tag },
    { id: 'hash', label: 'Hash Verifier', icon: ShieldCheck },
    { id: 'keys', label: 'Signing Keys', icon: FileKey2 },
    { id: 'stego', label: 'Steganography', icon: ImageIcon },
  ];

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-4">
      {/* Tab Bar (matching Screen 11 mockup) */}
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
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Status Toast Inline */}
      {statusMsg && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg border text-xs ${
            statusMsg.ok
              ? 'bg-accent-soft border-accent/40 text-accent'
              : 'bg-danger/10 border-danger/40 text-danger'
          }`}
        >
          <span className="truncate">{statusMsg.text}</span>
          <div className="flex items-center gap-2 shrink-0">
            {statusMsg.outputPath && hasElectronApi() && (
              <button
                type="button"
                onClick={() => getApi().shell.showItemInFolder(statusMsg.outputPath!)}
                className="underline font-medium hover:opacity-80"
              >
                Show in Folder
              </button>
            )}
            <button type="button" onClick={() => setStatusMsg(null)} className="opacity-70 hover:opacity-100">
              ✕
            </button>
          </div>
        </div>
      )}

      {/* TAB 1: AES-256-GCM VAULT (exact layout of Screen 11 mockup) */}
      {tab === 'vault' && (
        <div className="grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-4 items-start">
          {/* Left Main Vault Card */}
          <div className="ob-card p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-ink">AES-256-GCM File &amp; Folder Vault</h2>
              <p className="text-xs text-muted mt-0.5">
                Authenticated local encryption · KDF: scrypt (N=16384, r=8, p=1) · .omnivault format
              </p>
            </div>

            <div className="border-2 border-dashed border-border-strong rounded-xl p-6 text-center bg-canvas/50 space-y-3">
              <div className="w-11 h-11 mx-auto rounded-xl bg-elevated border border-border flex items-center justify-center">
                <Lock className="w-5 h-5 text-muted" />
              </div>
              <div>
                <div className="text-sm font-semibold text-ink">Select files or folders to encrypt/decrypt locally</div>
                <div className="text-xs text-subtle mt-0.5">Random 16-byte salt · 12-byte IV · 16-byte GCM auth tag</div>
              </div>
              <div className="flex items-center justify-center gap-2">
                <button type="button" onClick={browseVaultFiles} className="ob-btn-ghost px-3.5 py-1.5 text-xs font-medium text-ink">
                  Browse Files
                </button>
                <button type="button" onClick={browseVaultFolder} className="ob-btn-ghost px-3.5 py-1.5 text-xs font-medium text-ink">
                  Browse Folder
                </button>
              </div>
            </div>

            {vaultPaths.length > 0 && (
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {vaultPaths.map((p) => (
                  <div key={p} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-canvas border border-border text-xs">
                    <span className="truncate text-ink">{baseName(p)}</span>
                    <button
                      type="button"
                      onClick={() => setVaultPaths((prev) => prev.filter((x) => x !== p))}
                      className="text-subtle hover:text-danger"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <label className="text-xs font-medium text-muted">Master Passphrase</label>
              <div className="relative">
                <input
                  type={showVaultPass ? 'text' : 'password'}
                  value={vaultPass}
                  onChange={(e) => setVaultPass(e.target.value)}
                  placeholder="Enter a strong passphrase..."
                  className="ob-input w-full px-3.5 py-2.5 pr-10 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowVaultPass((s) => !s)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle hover:text-ink"
                >
                  {showVaultPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    className="h-1.5 rounded-full bg-canvas transition-colors"
                    style={{
                      backgroundColor: vaultPass && i <= vaultStrength.segments ? vaultStrength.color : undefined,
                    }}
                  />
                ))}
              </div>
              <div className="text-[11px] text-subtle">
                Strength: <span className="text-ink font-medium">{vaultStrength.label}</span> ({vaultEntropy}-bit est. entropy · scrypt KDF)
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div>
                <div className="text-xs font-medium text-ink">Shred Original After Encryption</div>
                <div className="text-[11px] text-subtle">Overwrites source file (3 passes) before unlink</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={shredAfterEncrypt}
                onClick={() => setShredAfterEncrypt((v) => !v)}
                className={`w-10 h-5 rounded-full relative shrink-0 transition-colors ${shredAfterEncrypt ? 'bg-accent' : 'bg-border-strong'}`}
              >
                <span className={`absolute left-0 top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${shredAfterEncrypt ? 'translate-x-[22px]' : 'translate-x-[2px]'}`} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleVaultOp('encrypt-file')}
                className="ob-btn-accent py-2.5 text-sm flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                Encrypt Files
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleVaultOp('decrypt-file')}
                className="ob-btn-primary py-2.5 text-sm font-medium flex items-center justify-center gap-2"
              >
                <Unlock className="w-4 h-4" />
                Decrypt
              </button>
            </div>

            {/* Quick Text Vault */}
            <div className="pt-3 border-t border-border space-y-2">
              <div className="text-xs font-semibold text-muted">Quick Text Note Vault (AES-256-GCM)</div>
              <textarea
                value={textVaultInput}
                onChange={(e) => setTextVaultInput(e.target.value)}
                placeholder="Paste sensitive note or OMNI1:... ciphertext..."
                className="ob-input w-full h-16 p-2.5 text-xs font-mono resize-none"
              />
              <div className="flex gap-2">
                <button type="button" onClick={() => handleTextVault('encrypt-text')} className="ob-btn-ghost px-3 py-1 text-xs">
                  Encrypt Text
                </button>
                <button type="button" onClick={() => handleTextVault('decrypt-text')} className="ob-btn-ghost px-3 py-1 text-xs">
                  Decrypt Text
                </button>
                {textVaultOutput && (
                  <button type="button" onClick={() => copy('tv-out', textVaultOutput)} className="ml-auto ob-btn-ghost px-2.5 py-1 text-xs">
                    {copiedId === 'tv-out' ? 'Copied' : 'Copy Output'}
                  </button>
                )}
              </div>
              {textVaultOutput && (
                <pre className="p-2.5 rounded bg-canvas border border-border font-mono text-[11px] text-accent break-all whitespace-pre-wrap max-h-24 overflow-auto">
                  {textVaultOutput}
                </pre>
              )}
            </div>
          </div>

          {/* Right Column Stacked Cards (exact match to mockup) */}
          <div className="space-y-4">
            {/* Checksum Verifier Card */}
            <div className="ob-card p-5 space-y-3">
              <div>
                <h2 className="text-base font-semibold text-ink">SHA-256 / MD5 Checksum Verifier</h2>
                <p className="text-xs text-muted mt-0.5">Verify cryptographic integrity of local files</p>
              </div>
              <button
                type="button"
                onClick={pickHashFile}
                className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-canvas border border-border hover:border-border-strong text-xs transition-colors"
              >
                <span className="truncate text-ink">{hashFilePath ? `${baseName(hashFilePath)} (${formatBytes(hashFileSize)})` : 'Choose local file to hash...'}</span>
                <FolderOpen className="w-3.5 h-3.5 text-subtle shrink-0 ml-2" />
              </button>
              <div className="flex gap-1.5">
                {(['sha256', 'sha512', 'md5', 'sha1'] as HashAlgo[]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => {
                      setHashAlgo(a);
                      if (hashFilePath) computeFileHash(hashFilePath, a);
                    }}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono uppercase border transition-colors ${
                      hashAlgo === a
                        ? 'bg-primary-soft text-primary border-primary/50'
                        : 'bg-canvas text-muted border-border hover:text-ink'
                    }`}
                  >
                    {a}
                  </button>
                ))}
              </div>
              <div className="space-y-1">
                <div className="text-[11px] text-subtle">Computed Hash:</div>
                <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-canvas border border-border">
                  <code className="text-[11px] font-mono text-ink break-all flex-1">
                    {computedHash || 'Select a file to compute streaming checksum'}
                  </code>
                  {computedHash && (
                    <button type="button" onClick={() => copy('chk-out', computedHash)} className="text-subtle hover:text-ink shrink-0">
                      {copiedId === 'chk-out' ? <Check className="w-3.5 h-3.5 text-accent" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[11px] text-subtle">Target Checksum / Reference Hash:</div>
                <input
                  value={targetHash}
                  onChange={(e) => setTargetHash(e.target.value)}
                  placeholder="Paste expected checksum..."
                  className="ob-input w-full px-3 py-2 font-mono text-[11px]"
                />
              </div>
              {hashMatches !== null && (
                <div
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${
                    hashMatches ? 'bg-accent-soft text-accent' : 'bg-danger/15 text-danger'
                  }`}
                >
                  {hashMatches ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                  {hashMatches ? 'Hash Matches Target' : 'Hash Mismatch!'}
                </div>
              )}
            </div>

            {/* Metadata Scrubber Card */}
            <div className="ob-card p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-ink">Universal Metadata &amp; EXIF Scrubber</h2>
                  <p className="text-xs text-muted mt-0.5">Strip EXIF, XMP, PDF info &amp; media tags offline</p>
                </div>
                <button type="button" onClick={inspectMetaFiles} className="ob-btn-ghost px-2.5 py-1 text-xs shrink-0">
                  Add Files
                </button>
              </div>
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {metaItems.map((m) => (
                  <div key={m.path} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-canvas border border-border text-xs">
                    <div className="min-w-0">
                      <div className="text-ink truncate font-medium">{m.name}</div>
                      <div className="text-[11px] text-subtle truncate">
                        {m.supported
                          ? `${m.tagCount} tag${m.tagCount === 1 ? '' : 's'} detected (${m.engine})`
                          : m.note}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMetaItems((prev) => prev.filter((x) => x.path !== m.path))}
                      className="text-subtle hover:text-danger shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {!metaItems.length && (
                  <div className="text-xs text-subtle py-4 text-center border border-dashed border-border rounded-lg">
                    Supports JPG, PNG, WebP, TIFF, PDF, MP4, MKV, MP3, FLAC
                  </div>
                )}
              </div>
              <div className="text-[11px] text-subtle">
                {metaItems.length} file(s) queued · {totalMetaTags} metadata tag(s) detected
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={!metaItems.length || busy}
                  onClick={scrubAllMeta}
                  className="ob-btn-accent px-4 py-2 text-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Tag className="w-3.5 h-3.5" />
                  Scrub All Metadata
                </button>
                <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={backupBeforeScrub}
                    onChange={(e) => setBackupBeforeScrub(e.target.checked)}
                  />
                  Backup originals first
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PASSWORD & PASSPHRASE GENERATOR */}
      {tab === 'password' && (
        <div className="ob-card p-5 max-w-3xl space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-ink">Password &amp; Passphrase Generator</h2>
              <p className="text-xs text-muted">Generated with Node CSPRNG (crypto.randomInt)</p>
            </div>
            <div className="flex rounded-lg border border-border overflow-hidden">
              <button
                type="button"
                onClick={() => setPwMode('password')}
                className={`px-3 py-1 text-xs ${pwMode === 'password' ? 'bg-primary text-white' : 'text-muted hover:bg-hover'}`}
              >
                Password
              </button>
              <button
                type="button"
                onClick={() => setPwMode('passphrase')}
                className={`px-3 py-1 text-xs ${pwMode === 'passphrase' ? 'bg-primary text-white' : 'text-muted hover:bg-hover'}`}
              >
                Passphrase
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 p-3 rounded-xl bg-canvas border border-border">
            <code className="flex-1 font-mono text-base text-accent break-all">
              {generatedPw || 'Click Generate to create a secret'}
            </code>
            {generatedPw && (
              <button type="button" onClick={() => copy('pw-main', generatedPw)} className="ob-btn-ghost p-2">
                {copiedId === 'pw-main' ? <Check className="w-4 h-4 text-accent" /> : <Copy className="w-4 h-4" />}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-muted">
              Entropy: <strong className="text-ink">{generatedEntropy} bits</strong>
            </span>
            <span style={{ color: strengthLabel(generatedEntropy).color }} className="font-medium">
              {strengthLabel(generatedEntropy).label}
            </span>
          </div>

          {pwMode === 'password' ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <div className="flex justify-between text-xs text-muted">
                  <span>Length</span>
                  <span className="font-mono text-ink">{pwLen} characters</span>
                </div>
                <input type="range" min={8} max={64} value={pwLen} onChange={(e) => setPwLen(Number(e.target.value))} className="w-full" />
              </div>
              <div className="flex flex-wrap gap-4 text-xs text-muted">
                {(
                  [
                    ['Uppercase (A-Z)', pwUpper, setPwUpper],
                    ['Lowercase (a-z)', pwLower, setPwLower],
                    ['Numbers (0-9)', pwNum, setPwNum],
                    ['Symbols (!@#$)', pwSym, setPwSym],
                    ['Exclude Ambiguous (0O1l)', pwNoAmb, setPwNoAmb],
                  ] as Array<[string, boolean, React.Dispatch<React.SetStateAction<boolean>>]>
                ).map(([label, val, setter]) => (
                  <label key={label} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={val}
                      onChange={(e) => setter(e.target.checked)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-muted">Words: {phraseWords}</label>
                <input type="range" min={3} max={12} value={phraseWords} onChange={(e) => setPhraseWords(Number(e.target.value))} className="w-full" />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted">Separator</label>
                <input value={phraseSep} onChange={(e) => setPhraseSep(e.target.value)} className="ob-input w-full px-2.5 py-1.5 text-xs font-mono" />
              </div>
              <label className="flex items-center gap-2 text-xs text-muted self-end pb-1.5 cursor-pointer">
                <input type="checkbox" checked={phraseCap} onChange={(e) => setPhraseCap(e.target.checked)} />
                Capitalize Words
              </label>
            </div>
          )}

          <div className="flex gap-2">
            <button type="button" onClick={() => generatePassword(1)} className="ob-btn-accent px-4 py-2 text-xs flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" /> Generate
            </button>
            <button type="button" onClick={() => generatePassword(5)} className="ob-btn-ghost px-4 py-2 text-xs">
              Generate Batch (5)
            </button>
          </div>

          {pwBatch.length > 1 && (
            <div className="space-y-1.5 pt-2 border-t border-border">
              {pwBatch.map((item, i) => (
                <div key={i} className="flex items-center justify-between gap-2 px-3 py-1.5 rounded bg-canvas border border-border font-mono text-xs">
                  <span className="truncate text-ink">{item}</span>
                  <button type="button" onClick={() => copy(`pw-b-${i}`, item)} className="text-subtle hover:text-ink">
                    {copiedId === `pw-b-${i}` ? <Check className="w-3.5 h-3.5 text-accent" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: FILE SHREDDER */}
      {tab === 'shred' && (
        <div className="ob-card p-5 max-w-3xl space-y-4">
          <div>
            <h2 className="text-base font-semibold text-ink">Secure File Shredder</h2>
            <p className="text-xs text-muted mt-0.5">
              Overwrites file data with CSPRNG bytes + final zero pass before renaming &amp; unlinking.
            </p>
          </div>
          <div className="p-3 rounded-lg bg-warning/10 border border-warning/40 text-xs text-warning flex items-start gap-2">
            <FileWarning className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Deletion is permanent and bypasses the Recycle Bin. On SSDs/NVMe/flash storage, controller wear-leveling may retain copies of overwritten blocks at the hardware layer.
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button type="button" onClick={pickShredFiles} className="ob-btn-ghost px-3.5 py-2 text-xs text-ink">
              Select Files to Shred
            </button>
            <div className="flex items-center gap-1.5 text-xs text-muted">
              Passes:
              {[1, 3, 7].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setShredPasses(p)}
                  className={`px-2.5 py-1 rounded border font-mono ${
                    shredPasses === p ? 'bg-danger/20 border-danger text-danger' : 'border-border bg-canvas'
                  }`}
                >
                  {p}x
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            {shredPaths.map((p) => (
              <div key={p} className="flex items-center justify-between px-3 py-2 rounded-lg bg-canvas border border-border text-xs">
                <span className="truncate text-ink">{p}</span>
                <button type="button" onClick={() => setShredPaths((prev) => prev.filter((x) => x !== p))} className="text-subtle hover:text-danger">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            disabled={!shredPaths.length || busy}
            onClick={() => setConfirmShredOpen(true)}
            className="px-4 py-2 rounded-lg bg-danger text-white text-xs font-semibold hover:brightness-110 disabled:opacity-50 flex items-center gap-1.5"
          >
            <Flame className="w-4 h-4" /> Shred {shredPaths.length} File(s) Permanently
          </button>

          {confirmShredOpen && (
            <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
              <div className="ob-card p-5 max-w-md w-full space-y-4 shadow-2xl">
                <h3 className="text-base font-semibold text-danger">Confirm Permanent Shred</h3>
                <p className="text-xs text-muted">
                  This will overwrite {shredPaths.length} file(s) with {shredPasses} passes and permanently delete them. This action cannot be undone.
                </p>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setConfirmShredOpen(false)} className="ob-btn-ghost px-3 py-1.5 text-xs">
                    Cancel
                  </button>
                  <button type="button" onClick={executeShred} className="px-3 py-1.5 rounded-lg bg-danger text-white text-xs font-semibold">
                    Yes, Shred Now
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: METADATA SCRUBBER FULL VIEW */}
      {tab === 'metadata' && (
        <div className="ob-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink">Universal Metadata &amp; EXIF Scrubber</h2>
              <p className="text-xs text-muted">Uses Sharp (images), pdf-lib (PDF), and FFmpeg (audio/video)</p>
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={inspectMetaFiles} className="ob-btn-ghost px-3 py-1.5 text-xs text-ink">
                Select Files
              </button>
              <button
                type="button"
                disabled={!metaItems.length || busy}
                onClick={scrubAllMeta}
                className="ob-btn-accent px-3.5 py-1.5 text-xs disabled:opacity-50"
              >
                Scrub All ({totalMetaTags} tags)
              </button>
            </div>
          </div>
          <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer">
            <input type="checkbox" checked={backupBeforeScrub} onChange={(e) => setBackupBeforeScrub(e.target.checked)} />
            Keep `.backup` copy before overwriting original file
          </label>
          <div className="space-y-3">
            {metaItems.map((m) => (
              <div key={m.path} className="ob-card-elevated p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-ink">{m.name}</div>
                  <span className="text-[11px] font-mono text-muted">
                    {formatBytes(m.sizeBytes)} · {m.tagCount} tags · {m.engine}
                  </span>
                </div>
                {m.supported ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5 text-[11px] font-mono">
                    {Object.entries(m.tags).map(([k, v]) => (
                      <div key={k} className="px-2 py-1 rounded bg-canvas border border-border truncate">
                        <span className="text-subtle">{k}:</span> <span className="text-ink">{v}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-warning">{m.note}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: HASH & HMAC VERIFIER */}
      {tab === 'hash' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="ob-card p-5 space-y-3">
            <h2 className="text-base font-semibold text-ink">Text Digests (All Algorithms)</h2>
            <textarea
              value={hashTextInput}
              onChange={(e) => setHashTextInput(e.target.value)}
              className="ob-input w-full h-24 p-3 font-mono text-xs resize-none"
            />
            <button type="button" onClick={computeTextHashes} className="ob-btn-primary px-3.5 py-1.5 text-xs">
              Compute Hashes
            </button>
            <div className="space-y-1.5">
              {Object.entries(textHashes).map(([alg, digest]) => (
                <div key={alg} className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-canvas border border-border text-[11px] font-mono">
                  <span className="uppercase text-primary w-14 shrink-0">{alg}</span>
                  <span className="truncate text-ink flex-1">{digest}</span>
                  <button type="button" onClick={() => copy(`h-${alg}`, digest)} className="text-subtle hover:text-ink">
                    {copiedId === `h-${alg}` ? <Check className="w-3.5 h-3.5 text-accent" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="ob-card p-5 space-y-3">
            <h2 className="text-base font-semibold text-ink">HMAC Signer</h2>
            <input
              value={hmacSecret}
              onChange={(e) => setHmacSecret(e.target.value)}
              placeholder="Secret key..."
              className="ob-input w-full px-3 py-2 text-xs font-mono"
            />
            <div className="flex gap-2">
              {(['sha256', 'sha512', 'sha1'] as HashAlgo[]).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => setHashAlgo(a)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono uppercase border ${
                    hashAlgo === a ? 'bg-primary-soft border-primary text-primary' : 'border-border bg-canvas text-muted'
                  }`}
                >
                  HMAC-{a}
                </button>
              ))}
              <button type="button" onClick={computeHmac} className="ml-auto ob-btn-accent px-3 py-1 text-xs">
                Sign Text
              </button>
            </div>
            {hmacResult && (
              <pre className="p-3 rounded bg-canvas border border-border font-mono text-[11px] text-accent break-all whitespace-pre-wrap">
                {hmacResult}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: SIGNING KEYS (Ed25519 / RSA) */}
      {tab === 'keys' && (
        <div className="ob-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink">Asymmetric Keypair &amp; File Signer</h2>
              <p className="text-xs text-muted">Native Node crypto Ed25519 / RSA key generation, signing, and verification</p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={keyType}
                onChange={(e) => setKeyType(e.target.value as 'ed25519' | 'rsa')}
                className="ob-input px-2.5 py-1.5 text-xs"
              >
                <option value="ed25519">Ed25519 (Fast, Modern)</option>
                <option value="rsa">RSA-SHA256</option>
              </select>
              {keyType === 'rsa' && (
                <select
                  value={rsaBits}
                  onChange={(e) => setRsaBits(Number(e.target.value) as 2048 | 4096)}
                  className="ob-input px-2.5 py-1.5 text-xs"
                >
                  <option value={2048}>2048-bit</option>
                  <option value={4096}>4096-bit</option>
                </select>
              )}
              <button type="button" disabled={busy} onClick={generateKeys} className="ob-btn-accent px-3.5 py-1.5 text-xs">
                Generate Keypair
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted">
                <span>Public Key (PEM)</span>
                {pubKeyPem && <button type="button" onClick={() => copy('pub', pubKeyPem)} className="hover:text-ink">Copy</button>}
              </div>
              <textarea value={pubKeyPem} onChange={(e) => setPubKeyPem(e.target.value)} className="ob-input w-full h-32 p-2.5 font-mono text-[11px] resize-none" placeholder="-----BEGIN PUBLIC KEY-----" />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-muted">
                <span>Private Key (PEM)</span>
                {privKeyPem && <button type="button" onClick={() => copy('priv', privKeyPem)} className="hover:text-ink">Copy</button>}
              </div>
              <textarea value={privKeyPem} onChange={(e) => setPrivKeyPem(e.target.value)} className="ob-input w-full h-32 p-2.5 font-mono text-[11px] resize-none" placeholder="-----BEGIN PRIVATE KEY-----" />
            </div>
          </div>

          <div className="pt-2 border-t border-border space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const fp = await getApi().dialog.openFile();
                  if (fp) setSignFilePath(fp);
                }}
                className="ob-btn-ghost px-3 py-1.5 text-xs"
              >
                {signFilePath ? `File: ${baseName(signFilePath)}` : 'Pick File (Optional)'}
              </button>
              {signFilePath && (
                <button type="button" onClick={() => setSignFilePath('')} className="text-xs text-subtle hover:text-danger">
                  Clear file
                </button>
              )}
              <button type="button" onClick={signData} disabled={!privKeyPem || busy} className="ob-btn-primary px-3 py-1.5 text-xs">
                Sign
              </button>
              <button type="button" onClick={verifySig} disabled={!pubKeyPem || !signatureB64 || busy} className="ob-btn-accent px-3 py-1.5 text-xs">
                Verify Signature
              </button>
              {verifyResult && (
                <span className={`px-2.5 py-1 rounded text-xs font-medium ${verifyResult.valid ? 'bg-accent-soft text-accent' : 'bg-danger/15 text-danger'}`}>
                  {verifyResult.msg}
                </span>
              )}
            </div>
            {!signFilePath && (
              <textarea
                value={signText}
                onChange={(e) => setSignText(e.target.value)}
                placeholder="Or enter message text to sign / verify..."
                className="ob-input w-full h-20 p-2.5 font-mono text-xs resize-none"
              />
            )}
            <textarea
              value={signatureB64}
              onChange={(e) => setSignatureB64(e.target.value)}
              placeholder="Base64 signature..."
              className="ob-input w-full h-20 p-2.5 font-mono text-[11px] resize-none"
            />
          </div>
        </div>
      )}

      {/* TAB 7: IMAGE LSB STEGANOGRAPHY */}
      {tab === 'stego' && (
        <div className="ob-card p-5 max-w-3xl space-y-4">
          <div>
            <h2 className="text-base font-semibold text-ink">Image LSB Steganography</h2>
            <p className="text-xs text-muted mt-0.5">
              Hides UTF-8 text inside the least significant bits of PNG RGB pixels (alpha channel untouched, outputs lossless .png)
            </p>
          </div>
          <button
            type="button"
            onClick={pickStegoImage}
            className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-lg bg-canvas border border-border text-xs hover:border-border-strong"
          >
            <span className="truncate text-ink">{stegoImage || 'Choose cover / stego image (PNG recommended)...'}</span>
            <FolderOpen className="w-4 h-4 text-subtle shrink-0 ml-2" />
          </button>
          <div className="space-y-1.5">
            <label className="text-xs text-muted">Secret Message to Hide</label>
            <textarea
              value={stegoSecret}
              onChange={(e) => setStegoSecret(e.target.value)}
              placeholder="Enter secret text to embed..."
              className="ob-input w-full h-24 p-3 font-mono text-xs resize-none"
            />
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={!stegoImage || !stegoSecret || busy} onClick={handleStegoHide} className="ob-btn-accent px-4 py-2 text-xs">
              Hide Message in PNG
            </button>
            <button type="button" disabled={!stegoImage || busy} onClick={handleStegoExtract} className="ob-btn-primary px-4 py-2 text-xs">
              Extract Hidden Message
            </button>
          </div>
          {stegoExtracted && (
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted">Extracted Message</div>
              <pre className="p-3 rounded-lg bg-canvas border border-accent/40 font-mono text-xs text-accent whitespace-pre-wrap break-all">
                {stegoExtracted}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
