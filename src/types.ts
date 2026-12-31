export type TabId = 'home' | 'chat' | 'ai-chat' | 'settings';

export type ActivationMode = 'manual' | 'auto';

export type PolitenessLevel = 'short' | 'polite' | 'formal';

export type VoicePresetId =
  | 'male_young'
  | 'male_mid'
  | 'female_young'
  | 'female_mid';

export type MessageKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'file'
  | 'voice_note'
  | 'video_circle'
  | 'library_share'
  | 'call_event';

export type AudioOutputRoute = 'earpiece' | 'speaker';

export type OfflineSpeakerId = 'dmitri' | 'ruslan' | 'irina';

export interface VoicePreset {
  id: VoicePresetId;
  offlineSpeaker: OfflineSpeakerId;
  label: string;
  gender: 'male' | 'female';
  ageLabel: string;
  pitch: number;
  rate: number;
}

export interface VoiceConfig {
  presetId: VoicePresetId;
  pitch: number;
  rate: number;
  dayVolume: number;
  nightFirstVolume: number;
  nightActiveVolume: number;
  voiceURI: string;
}

export interface VoiceNameSample {
  id: string;
  label: string;
  dataUrl: string;
  durationSec: number;
  createdAt: number;
}

export interface DeviceProfile {
  id: string;
  assistantName: string;
  ownerName: string;
  ownerGreeting: string;
  online: boolean;
  allowed: boolean;
  avatarKind: 'robot' | 'home';
  voice: VoiceConfig;
  voiceSamples?: VoiceNameSample[];
  ip?: string;
  port?: number;
  isNativePeer?: boolean;
  connectionKind?: 'lan' | 'wifi_direct';
  p2pAddress?: string;
  pairStatus?: 'pending_out' | 'pending_in' | 'paired';
}

export interface MediaAttachment {
  name: string;
  mimeType: string;
  url: string;
  sizeBytes: number;
  durationSec?: number;
  localPath?: string;
  transferId?: string;
  transferProgress?: number; // 0..100
  transferState?: 'sending' | 'receiving' | 'done' | 'error' | 'cancelled';
  transferError?: string;
}

export interface LibrarySharePayload {
  bundleJson: string;
  entryCount: number;
  senderName: string;
  accepted?: boolean;
  acceptedSummary?: string;
}

export interface ChatMessage {
  id: string;
  fromDeviceId: string;
  toDeviceId: string;
  kind: MessageKind;
  rawText: string;
  spokenText: string;
  politeness: PolitenessLevel;
  timestamp: number;
  delivered: boolean;
  deliveryError?: string;
  announced: boolean;
  protocolVersion?: number;
  attachment?: MediaAttachment;
  libraryShare?: LibrarySharePayload;
}

export interface TimerItem {
  id: string;
  label: string;
  durationSec: number;
  remainingSec: number;
  status: 'running' | 'paused' | 'ringing' | 'done';
  repeatStep: number;
  nextRepeatInSec: number;
  createdAt: number;
  fallbackTargetName?: string;
  fallbackTargetDeviceId?: string;
  fallbackSent?: boolean;
  source?: 'local' | 'remote';
  alertType?: 'timer' | 'sos';
  fromDeviceId?: string;
  fromOwnerName?: string;
  escalationId?: string;
  ringStartedAt?: number;
  ringDurationSec?: number;
  forwardDelaySec?: number;
  repeatIntervalSec?: number;
  remoteAcknowledgedBy?: string;
  sosFollowupText?: string;
}

export interface NoteItem {
  id: string;
  text: string;
  kind: 'note' | 'shopping';
  done: boolean;
  createdAt: number;
}

export interface ConversationEntry {
  id: string;
  role: 'user' | 'assistant';
  speakerName: string;
  text: string;
  timestamp: number;
  source?: 'local' | 'tool' | 'network' | 'web_hint';
  nightPhase?: 'day' | 'whisper_first' | 'quiet_reply';
}

export interface OfflineGuide {
  id: string;
  title: string;
  category: string;
  keywords: string[];
  summary: string;
  steps: string[];
  officialUrl?: string;
  officialDomain?: string;
}

export type CallType = 'audio' | 'video';

export type CallStatus =
  | 'idle'
  | 'ringing_incoming'
  | 'outgoing'
  | 'connected'
  | 'declined'
  | 'ended';

export interface ActiveCall {
  id: string;
  fromDeviceId: string;
  toDeviceId: string;
  type: CallType;
  status: CallStatus;
  startedAt: number;
  connectedAt?: number;
  micMuted: boolean;
  speakerMuted: boolean;
  audioOutput: AudioOutputRoute; // громкая связь по умолчанию или внутренний динамик
  cameraFacing: 'user' | 'environment'; // фронтальная или тыловая камера
  videoEnabled: boolean;
  declineReason?: string;
}

export interface FloatingButtonConfig {
  enabled: boolean;
  xPercent: number; // 0..100 по горизонтали
  yPercent: number; // 0..100 по вертикали
  idleOpacity: number; // 0..100 (по умолчанию 50)
  idleDelaySec: number; // 0 = не затухать (по умолчанию 30)
}

export interface AppSettings {
  activeDeviceId: string;
  activationMode: ActivationMode;
  listeningEnabled: boolean;
  speakerEnabled: boolean;
  micEnabled: boolean;
  wakeSensitivity: number;
  nightMode: boolean;
  nightReplied: boolean;
  wifiListening: boolean;
  politenessDefault: PolitenessLevel;
  trustedDomains: string[];
  selectedVpnApp: string; // Одно выбранное установленное VPN-приложение (для Android)
  autoReadIncoming?: boolean; // Читать вслух только входящие сообщения от собеседников (выкл по умолчанию)
  floatingButton?: FloatingButtonConfig;
  timerForwardEnabled?: boolean; // Автопересылка неотвеченного таймера помощникам по умолчанию
  timerForwardPeerIds?: string[]; // Выбранные Wi-Fi помощники для таймера
  timerForwardDelaySec?: number; // Через сколько секунд пересылать (по умолчанию 300 = 5 мин)
  timerRingDurationSec?: number; // Сколько минут повторять локальное голосовое напоминание (по умолчанию 300 = 5 мин)
  timerRepeatIntervalSec?: number; // Как часто повторять голосовое напоминание (по умолчанию 30 сек)
  qwenThinkingSeconds?: number; // Максимальное ожидание ответа Qwen: 35 сек или 1–10 мин
  qwenCpuThreads?: number; // Количество CPU-потоков Qwen: 3 / 4 / 5
  qwenOnlyMode?: boolean; // Голосовой режим напрямую в Qwen без библиотеки и маршрутизации
  sosEnabled?: boolean; // Голосовая команда SOS
  sosPeerIds?: string[]; // Фиксированные Wi-Fi помощники для тревоги SOS
}

export interface PersistedState {
  devices: DeviceProfile[];
  peers: DeviceProfile[]; // Реально найденные или вручную открытые контакты в Wi-Fi
  messages: ChatMessage[];
  timers: TimerItem[];
  notes: NoteItem[];
  history: ConversationEntry[];
  settings: AppSettings;
}

export type KnowledgeScope = 'public' | 'private';

export type KnowledgeSource = 'starter' | 'owner' | 'imported';

export interface KnowledgeEntry {
  id: string;
  scope: KnowledgeScope;
  category: string;
  triggers: string[]; // Похожие формулировки и фразы пользователя
  query: string; // Основной пример фразы
  answer: string; // Ответ помощника
  source: KnowledgeSource;
  updatedAt: number;
  checksum?: string;
  searchTokens?: string[];
}

export type KnowledgeImportMode = 'merge' | 'delta';

export interface KnowledgeBundle {
  format: 'alexmob-knowledge-library';
  formatVersion: 1;
  appVersion: string;
  scope: 'public'; // В передаваемый файл всегда попадает ТОЛЬКО общая обезличенная библиотека
  exportedAt: number;
  entryCount: number;
  sha256: string;
  entries: Omit<KnowledgeEntry, 'scope'>[];
}

export interface KnowledgeImportReport {
  totalInFile: number;
  added: number;
  updated: number;
  skipped: number;
  checksumValid: boolean;
  mode: KnowledgeImportMode;
  backupCreated: boolean;
}

export interface KnowledgeStats {
  publicCount: number;
  privateCount: number;
  estimatedBytes: number;
  budgetBytes: number; // Бюджет библиотеки на телефоне: 1 ГБ (1024 МБ)
  hasBackup: boolean;
  lastBackupAt: number | null;
  phoneAvailableBytes: number | null;
  phoneTotalBytes: number | null;
}

