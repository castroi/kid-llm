import type { AiProviderId } from '@castroi/llm-providers';
import type { ModelInfo } from '@castroi/llm-providers';
import type { ToolSpec } from '@castroi/llm-providers';
import type { BackupSource, ImportResult } from '../core/backup';
import type { MemoryNotes } from '../core/memory';
import type { AppVersion } from '../core/version';
import type { Backup, HandOver } from '../storage/backup';
import type { PinResult } from '../storage/pin';
import type { Settings } from '../storage/settings';
import type { LoggedToolCall } from '../storage/toolLog';

/**
 * Everything the parent area needs from the phone and the provider, so tests can stand in
 * for both. There is no way to read the saved key back: the area only learns whether one exists.
 */
export interface ParentServices {
  loadSettings: () => Settings;
  /** False when the phone refused to save. */
  saveSettings: (settings: Settings) => boolean;
  hasApiKey: (provider: AiProviderId) => boolean;
  /** Saves the key; an empty key removes the saved one. False when the phone refused. */
  saveApiKey: (provider: AiProviderId, apiKey: string) => boolean;
  /** Checks the typed key, or the saved one when nothing was typed. Rejects with an AiError. */
  checkConnection: (provider: AiProviderId, typedKey: string) => Promise<string | null>;
  /** The provider's models, asked for with the typed key, or the saved one when nothing was typed. Rejects with an AiError. */
  listModels: (provider: AiProviderId, typedKey: string) => Promise<ModelInfo[]>;
  /** A tool server's tools, asked for with its token ('' = none). Rejects with an AiError. */
  listTools: (url: string, token: string) => Promise<ToolSpec[]>;
  /** Why tool calls were refused or failed lately, newest first: in memory only (src/app/toolProblems.ts). */
  recentToolProblems: () => string[];
  /** Every tool call that left the phone, newest first (src/storage/toolLog.ts). */
  loadToolLog: () => LoggedToolCall[];
  /** Why her messages failed lately, newest first: in memory only (src/app/sendProblems.ts). */
  recentSendProblems: () => string[];
  /** A key or settings other than the defaults are saved on the phone. */
  hasSetup: () => boolean;
  /** Removes the saved key and puts the settings back to the defaults. False when the phone refused. */
  forgetSetup: () => boolean;
  hasPin: () => boolean;
  setPin: (pin: string) => Promise<boolean>;
  checkPin: (pin: string) => Promise<PinResult>;
  /** How many milliseconds the area stays locked after too many wrong codes; 0 when it isn't. */
  lockedFor: () => number;
  sentToday: () => number;
  resetUsage: () => boolean;
  /** Removes every chat, every memory note and the record of tool calls from the phone. Rejects when it could not. */
  deleteAllChats: () => Promise<void>;
  /** The memory notes on the phone (src/storage/memory.ts). */
  loadMemory: () => MemoryNotes;
  /** Saves the memory notes, apart from the settings. False when the phone refused. */
  saveMemory: (notes: MemoryNotes) => boolean;
  /** Whether a text holds a piece of a saved key or a tool server's token; the screen gets only the answer. */
  noteHasSecret: (text: string) => boolean;
  /** Every chat on the phone and the memory notes as one backup file. Never the key, the code or the settings. Rejects when the chats can't be read. */
  makeBackup: () => Promise<Backup>;
  /** Hands a made backup to the parent: the share sheet where it takes files, a download elsewhere. Called straight from a tap. */
  saveBackup: (backup: Backup) => Promise<HandOver>;
  /** Adds a backup file's chats to the phone (its notes wait for approval); chats already here are left as they are. Rejects with BackupError for a file that is no backup. */
  importBackup: (file: BackupSource) => Promise<ImportResult>;
  /** Which build of the app is on this phone. */
  version: AppVersion;
}
