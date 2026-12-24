import type {
  DeviceProfile,
  OfflineGuide,
  PersistedState,
  VoicePreset,
} from '../types';

export const TRUSTED_DOMAINS = [
  'support.google.com',
  'www.mi.com',
  'support.apple.com',
  'ru.wikipedia.org',
];

export const VOICE_PRESETS: VoicePreset[] = [
  {
    id: 'male_young',
    offlineSpeaker: 'dmitri',
    label: 'Мужской · молодой',
    gender: 'male',
    ageLabel: 'Офлайн · Dmitri',
    pitch: 1.0,
    rate: 1.0,
  },
  {
    id: 'male_mid',
    offlineSpeaker: 'ruslan',
    label: 'Мужской · средних лет',
    gender: 'male',
    ageLabel: 'Офлайн · Ruslan',
    pitch: 0.9,
    rate: 0.94,
  },
  {
    id: 'female_young',
    offlineSpeaker: 'irina',
    label: 'Женский · молодой',
    gender: 'female',
    ageLabel: 'Офлайн · Irina (ясный)',
    pitch: 1.06,
    rate: 1.02,
  },
  {
    id: 'female_mid',
    offlineSpeaker: 'irina',
    label: 'Женский · средних лет',
    gender: 'female',
    ageLabel: 'Офлайн · Irina (спокойный)',
    pitch: 0.96,
    rate: 0.92,
  },
];

export const DEFAULT_DEVICES: DeviceProfile[] = [
  {
    id: 'device-alex',
    assistantName: 'Алекс',
    ownerName: '',
    ownerGreeting: '',
    online: true,
    allowed: true,
    avatarKind: 'robot',
    voice: {
      presetId: 'male_young',
      pitch: 1.02,
      rate: 1.0,
      dayVolume: 0.9,
      nightFirstVolume: 0.25,
      nightActiveVolume: 0.5,
      voiceURI: '',
    },
  },
];

export function createDemoPeer(): DeviceProfile {
  return {
    id: 'peer-demo-1',
    assistantName: 'Собеседник (проверка)',
    ownerName: '',
    ownerGreeting: '',
    online: true,
    allowed: true,
    avatarKind: 'robot',
    voice: {
      presetId: 'male_mid',
      pitch: 0.86,
      rate: 0.93,
      dayVolume: 0.9,
      nightFirstVolume: 0.26,
      nightActiveVolume: 0.52,
      voiceURI: '',
    },
  };
}

export const OFFLINE_GUIDES: OfflineGuide[] = [
  {
    id: 'guide-wifi',
    title: 'Как включить Wi-Fi на телефоне',
    category: 'Связь',
    keywords: ['wifi', 'wi-fi', 'вайфай', 'вай фай', 'интернет', 'сеть'],
    summary: 'Простой способ подключить телефон к домашнему роутеру.',
    steps: [
      'Проведите пальцем сверху экрана вниз, чтобы открыть шторку.',
      'Нажмите на значок Wi-Fi (дуги), чтобы он загорелся.',
      'Удерживайте этот значок, выберите название своей домашней сети.',
      'Введите пароль с обратной стороны роутера и нажмите «Подключить».',
    ],
    officialUrl: 'https://support.google.com/android/answer/9075847?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-font',
    title: 'Как увеличить шрифт, чтобы лучше видеть',
    category: 'Экран',
    keywords: ['шрифт', 'крупный', 'буквы', 'плохо видно', 'размер текста', 'увеличить'],
    summary: 'Сделаем буквы крупнее и удобнее для чтения без очков.',
    steps: [
      'Откройте приложение «Настройки» (шестерёнка).',
      'Найдите пункт «Экран» и нажмите на него.',
      'Выберите «Размер шрифта» или «Размер текста».',
      'Сдвиньте ползунок вправо до удобного размера и вернитесь назад.',
    ],
    officialUrl: 'https://support.google.com/accessibility/android/answer/11183305?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-volume',
    title: 'Не слышно собеседника или уведомления',
    category: 'Звук',
    keywords: ['звук', 'громкость', 'тихо', 'не слышно', 'динамик', 'без звука'],
    summary: 'Проверяем громкость звонка, речи и режим «Не беспокоить».',
    steps: [
      'Нажмите верхнюю качельку громкости на боку телефона.',
      'Нажмите на три точки (или значок колокольчика) рядом с ползунком.',
      'Прибавьте «Мультимедиа» (для голоса помощника) и «Звонки».',
      'Проверьте в верхней шторке, что не включён режим «Не беспокоить».',
    ],
    officialUrl: 'https://support.google.com/android/answer/9082609?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-flashlight',
    title: 'Как быстро включить фонарик',
    category: 'Удобство',
    keywords: ['фонарик', 'свет', 'подсветить', 'темно'],
    summary: 'Включается за одно нажатие без поиска приложений.',
    steps: [
      'Проведите пальцем от самого верха экрана вниз.',
      'Если не видно, проведите вниз ещё раз.',
      'Нажмите на плитку «Фонарик» — загорится вспышка сзади.',
      'Чтобы выключить, нажмите на «Фонарик» повторно.',
    ],
    officialUrl: 'https://support.google.com/android/answer/9079644?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-storage',
    title: 'Закончилась память на телефоне',
    category: 'Память',
    keywords: ['память', 'место', 'очистить', 'не хватает', 'тормозит', 'медленно'],
    summary: 'Безопасная очистка без удаления нужных фото и контактов.',
    steps: [
      'Откройте «Настройки» → «О телефоне» → «Хранилище» (на Xiaomi — «Очистка»).',
      'Посмотрите, что занимает больше всего места: обычно это старые видео из чатов.',
      'Удалите только те старые видео и дубликаты, которые точно не нужны.',
      'Не удаляйте системные папки и не ставьте сторонние «ускорители».',
    ],
    officialUrl: 'https://support.google.com/android/answer/7431795?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-bluetooth',
    title: 'Как подключить наушники или колонку по Bluetooth',
    category: 'Связь',
    keywords: ['bluetooth', 'блютуз', 'наушники', 'колонка'],
    summary: 'Соединение беспроводного устройства за пару шагов.',
    steps: [
      'Включите наушники или колонку и подержите кнопку включения до мигания.',
      'На телефоне откройте «Настройки» → «Bluetooth» и включите переключатель.',
      'В списке внизу выберите название ваших наушников или колонки.',
      'Подтвердите запрос «Подключить» на экране.',
    ],
    officialUrl: 'https://support.google.com/android/answer/9075925?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-restart',
    title: 'Телефон завис или стал медленно отвечать',
    category: 'Помощь',
    keywords: ['завис', 'глючит', 'перезагрузить', 'перезагрузка', 'не работает'],
    summary: 'Спокойная перезагрузка обычно решает большинство мелких сбоев.',
    steps: [
      'Зажмите кнопку питания сбоку телефона на 3–5 секунд.',
      'Нажмите на экране «Перезагрузка» (не путайте со сбросом настроек).',
      'Подождите около минуты, пока телефон включится заново.',
      'Если экран совсем не реагирует, удерживайте кнопку питания 12–15 секунд.',
    ],
    officialUrl: 'https://support.google.com/android/answer/7663172?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-safety',
    title: 'Пришло подозрительное сообщение или ссылка',
    category: 'Безопасность',
    keywords: ['ссылка', 'мошенник', 'безопасно', 'смс', 'пароль', 'код', 'вирус'],
    summary: 'Главное правило защиты от обмана и опасных сайтов.',
    steps: [
      'Не переходите по ссылкам из незнакомых сообщений и не вводите коды из СМС.',
      'Никто из банка или поддержки не просит называть код подтверждения по телефону.',
      'Если не уверены — закройте сообщение и спросите близких или помощника.',
      'Скачивайте приложения только из официального магазина Google Play.',
    ],
    officialUrl: 'https://support.google.com/accounts/answer/6081260?hl=ru',
    officialDomain: 'support.google.com',
  },
  {
    id: 'guide-knowledge-library',
    title: 'Как обучать Алекса и передавать библиотеку знаний',
    category: 'Библиотека',
    keywords: ['библиотека', 'передать', 'выгрузить', 'поделиться', 'google диск', 'телеграм', 'память', 'обучить', 'резервная копия'],
    summary: 'Подробная памятка: куда сохраняются знания, как делиться и как безопасно объединять базы.',
    steps: [
      'После ответа на главной нажмите «Запомнить ответ» или «Исправить ответ» и выберите: «Общая» (можно делиться) или «Личная» (только для этого телефона).',
      'Чтобы выгрузить общую базу, откройте «Настройки → Библиотека знаний» и нажмите «Передать библиотеку».',
      'В Android откроется меню «Поделиться»: выберите Telegram, Google Диск, «Сохранить на телефон» или почту. Личная память никогда не отправляется.',
      'Чтобы принять чужой файл (.alexlib.json), нажмите «Загрузить и объединить» — выберите «Объединить» или «Только новое». Перед изменением программа проверит контрольную сумму и создаст резервную копию.',
      'Если загруженные данные не понравились — нажмите «Откатить» в том же разделе.',
    ],
  },
];

export function createInitialState(): PersistedState {
  return {
    devices: DEFAULT_DEVICES,
    peers: [], // Без фейковых контактов по умолчанию
    messages: [],
    timers: [],
    notes: [],
    history: [],
    settings: {
      activeDeviceId: 'device-alex',
      activationMode: 'manual',
      listeningEnabled: true,
      speakerEnabled: true,
      micEnabled: true,
      wakeSensitivity: 65,
      nightMode: false,
      nightReplied: false,
      wifiListening: true,
      politenessDefault: 'polite',
      trustedDomains: TRUSTED_DOMAINS,
      selectedVpnApp: '',
      autoReadIncoming: false,
    },
  };
}
