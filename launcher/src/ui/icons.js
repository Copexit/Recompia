// Shared SVG icons, escaping and backend error text helpers.
import {
  Activity, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleX,
  Clock, Copy, Crown, Download, ExternalLink, Eye, EyeOff, File, FileArchive, FileText, Folder, FolderOpen, Gamepad2,
  Globe, HardDrive, House, Image, Info, KeyRound, Keyboard, Link, LoaderCircle, Lock, LockOpen, LogIn, Minus, Monitor, Mouse,
  Newspaper, Palette, Pause, Pencil, Play, Plus, Puzzle, RefreshCw, RotateCcw, Save, Search, Send, Settings,
  SlidersHorizontal, Smartphone, Square, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, Trophy, Upload, User, UserCheck,
  Users, Wrench, X,
} from 'lucide';
import {
  faCircleInfo, faDisplay, faFloppyDisk, faGamepad, faRocket, faSliders, faVolumeHigh, faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons';
import { fromBackend } from '../backend-text.js';

const ICONS = {
  Activity, ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleX,
  Clock, Copy, Crown, Download, ExternalLink, Eye, EyeOff, File, FileArchive, FileText, Folder, FolderOpen, Gamepad2,
  Globe, HardDrive, House, Image, Info, KeyRound, Keyboard, Link, LoaderCircle, Lock, LockOpen, LogIn, Minus, Monitor, Mouse,
  Newspaper, Palette, Pause, Pencil, Play, Plus, Puzzle, RefreshCw, RotateCcw, Save, Search, Send, Settings,
  SlidersHorizontal, Smartphone, Square, ThumbsDown, ThumbsUp, Trash2, TriangleAlert, Trophy, Upload, User, UserCheck,
  Users, Wrench, X,
};

const FA_ICONS = {
  faCircleInfo, faDisplay, faFloppyDisk, faGamepad, faRocket, faSliders, faVolumeHigh, faWandMagicSparkles,
};

const FILLED = new Set(['play', 'square']);

export const errText = (e) => fromBackend(typeof e === 'string' ? e : e?.message ?? String(e));

export const errCode = (e) => (typeof e === 'object' && e !== null ? e.code ?? null : null);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const pascal = (name) => name.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** Finished SVG markup for a Lucide icon by kebab name ("folder-open"). */
export function icon(name, cls = '') {
  const node = ICONS[pascal(name)];
  if (!node) {
    if (import.meta.env?.DEV) console.warn(`icon "${name}" is not in src/ui/icons.js`);
    return '';
  }
  const fillCls = FILLED.has(name) ? ` i-${name}-fill` : '';
  const parts = node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
  return `<svg class="icon i-${name}${fillCls} ${cls}" viewBox="0 0 24 24" aria-hidden="true">${parts}</svg>`;
}

/** Finished SVG markup for a Font Awesome solid icon by kebab name ("floppy-disk"). */
export function faIcon(name, cls = '') {
  const def = FA_ICONS[`fa${pascal(name)}`];
  if (!def) {
    if (import.meta.env?.DEV) console.warn(`Font Awesome icon "${name}" is not in src/ui/icons.js`);
    return '';
  }
  const [w, h, , , path] = def.icon;
  const paths = (Array.isArray(path) ? path : [path]).map((d) => `<path d="${d}"/>`).join('');
  return `<svg class="icon fa i-${name} ${cls}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${paths}</svg>`;
}

/** Dittobyte mark for the top bar. */
export const dittoMark = () =>
  '<svg class="ditto" viewBox="0 0 40 28" aria-hidden="true"><path d="M3 2h14l-5 24H3zM23 2h14l-5 24h-9z" fill="currentColor"/></svg>';
