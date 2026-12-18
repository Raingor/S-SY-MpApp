// 景点、国家与导游内容服务：优先从后端 /api/content 拉取，仅网络离线时回退本地镜像数据
// 后端字段与本地镜像存在差异，本模块统一适配为页面所需结构
const local = require('./mirror-content');
const { asset } = require('../utils/asset-url');

const COUNTRY_STORAGE_KEY = 'sy_mp_country_id';
const DEFAULT_COUNTRY_ID = 'greece';
let cache = null;          // { countries, guides, cities, attractions, sampleItineraries, home }
let fetching = null;       // 进行中的请求 Promise（去重）
let remoteLoaded = false;
let loadState = { source: 'local', status: 'initial', reason: '' };
let fallbackNoticeShown = false;

const EMPTY_CONTENT = { settings: {}, countries: [], guides: [], cities: [], attractions: [], audioAlbums: [], guideVideos: [], shareCards: [], sampleItineraries: [], destinations: [], destinationCategories: [], heritageGuideBanners: [], miniprogramServiceEntries: [], attractionDetailPage: null, vehicleService: null, home: { eyebrow: '', title: '', description: '', banners: [] } };
const DEFAULT_COUNTRY = { id: DEFAULT_COUNTRY_ID, name: '希腊', nameTw: '希臘', nameEn: 'Greece', enabled: true, sort: 1 };
const FALLBACK_DESTINATION_CATEGORIES = [
  { key: 'culture', name: '文明溯源', nameTw: '文明溯源', nameEn: 'Heritage' },
  { key: 'island', name: '海岛度假', nameTw: '海島度假', nameEn: 'Island escapes' }
];

function hasRemoteContract(data) {
  return Boolean(
    data &&
    Array.isArray(data.cities) &&
    Array.isArray(data.attractions) &&
    Array.isArray(data.sampleItineraries) &&
    Array.isArray(data.routes) &&
    Array.isArray(data.destinations)
  );
}

function notifyFallback(state) {
  if (fallbackNoticeShown) return;
  fallbackNoticeShown = true;
  if (state.reason === 'offline') {
    wx.showToast({ title: '网络异常，当前显示离线内容', icon: 'none', duration: 2600 });
    return;
  }
  wx.showModal({
    title: '内容服务暂不可用',
    content: '线上内容接口字段不完整，当前页面不会使用本地镜像冒充正式数据，请稍后重试。',
    confirmText: '知道了',
    showCancel: false
  });
}

// 后端 image 为 './images/xxx.webp'（相对官网），小程序替换为本地素材映射
const IMAGE_FALLBACK = {
  'athens.webp': '/assets/images/dest/dest-athens.jpg',
  'santorini.webp': '/assets/images/dest/dest-santorini.jpg',
  'mykonos.webp': '/assets/images/dest/dest-mykonos.jpg',
  'delphi.webp': '/assets/images/dest/dest-delphi.jpg',
  'meteora.webp': '/assets/images/dest/dest-meteora.jpg',
  'meteora-square.webp': '/assets/images/dest/dest-meteora.jpg',
  'crete.webp': '/assets/images/dest/dest-crete.jpg',
  'nafplio.webp': '/assets/images/dest/dest-nafplion.jpg',
  'corinth.webp': '/assets/images/dest/dest-peloponnese.jpg',
  'plaka.webp': '/assets/images/dest/dest-athens.jpg'
};

function mapImage(path) {
  if (!path) return '';
  if (path.indexOf('/assets/') === 0) return asset(path); // 已是小程序本地路径
  const file = path.split('/').pop();
  const fallback = IMAGE_FALLBACK[file];
  return fallback ? asset(fallback) : mapManagedImage(path);
}

function mapGuideImage(path, fallback) {
  if (!path) return asset(fallback);
  if (path.indexOf('/assets/') === 0) return asset(path);
  if (/^https?:\/\//.test(path)) return path;
  const file = path.split('/').pop();
  if (file === 'richard-avatar.webp') return asset('/assets/images/guide/richard-avatar.jpg');
  if (file === 'richard-full.webp') return asset('/assets/images/guide/richard-full.jpg');
  const app = getApp();
  const base = (app && app.globalData && app.globalData.apiBase) || 'https://sy-greece.com';
  return base.replace(/\/$/, '') + '/images/' + file;
}

// 后台上传的图片保持远程地址，不套用旧素材文件名映射。
function mapManagedImage(path) {
  if (typeof path !== 'string' || !path.trim()) return '';
  const value = path.trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (value.indexOf('/assets/') === 0) return asset(value);
  const app = getApp();
  const base = (app && app.globalData && app.globalData.apiBase) || 'https://sy-greece.com';
  // 私有地图等受控接口路径必须原样拼接；不能塞进 /images/ 前缀。
  // Website 保证是绝对路径，但 "//api/..." 或 "./api/..." 也不应被当成素材名。
  const absolute = '/' + value.replace(/^(?:\.\/|\/)+/, '');
  if (/^\/api\//i.test(absolute)) return base.replace(/\/$/, '') + absolute;
  const relative = value.replace(/^(?:\.\/|\/)+/, '').replace(/^(?:images\/)+/, '');
  return base.replace(/\/$/, '') + '/images/' + relative;
}

// 后端 cities：mosaic 为图片路径数组
function adaptCities(remoteCities) {
  return (remoteCities || []).map((city) => {
    const mosaic = (Array.isArray(city.mosaic) ? city.mosaic : []).map(mapManagedImage).filter(Boolean).slice(0, 4);
    const coverImage = mapManagedImage(city.coverImage || '');
    return { ...city, coverImage, cover: coverImage || mosaic[0] || '', mosaic };
  });
}

// 后端 attractions：sizeLabel 可能写作 scale
function isPublished(item) {
  return item && item.enabled !== false && item.published !== false && !['draft', 'disabled', 'inactive', 'archived', 'unpublished'].includes(String(item.status || '').toLowerCase());
}

// 后台草稿/下架内容不得下发到前台；离线镜像与旧接口无 status 字段时视为公开，保持离线可用。
function isPublicRecord(item) {
  return item && (!Object.prototype.hasOwnProperty.call(item, 'status') || String(item.status).trim().toLowerCase() === 'published') &&
    item.enabled !== false && item.published !== false;
}

function isPublicAudioRecord(item) {
  // Website strips status after applying the published filter; reject explicit non-published fixtures.
  return item && (!Object.prototype.hasOwnProperty.call(item, 'status') || item.status === 'published') &&
    item.enabled !== false && item.published !== false;
}

function adaptAudioAlbums(albums) {
  return (Array.isArray(albums) ? albums : []).filter((album) => isPublicAudioRecord(album) && album.id).map((album) => ({
    ...album,
    cover: mapManagedImage(album.cover || album.image),
    episodes: (Array.isArray(album.episodes) ? album.episodes : [])
      .filter((episode) => isPublicAudioRecord(episode) && episode.id && episode.category === 'heritage' &&
        String(episode.albumId) === String(album.id) && !episode.attractionId && episode.isDemo !== true && episode.previewUrl)
      .map((episode) => ({ ...episode, cover: mapManagedImage(episode.cover) }))
  })).filter((album) => album.episodes.length > 0);
}

// 游览攻略视频：与音轨独立的公开条目；播放鉴权/签名 URL 一律由 accessUrl 服务端决定。
function adaptGuideVideos(videos) {
  const clean = (value) => typeof value === 'string' ? value.trim() : '';
  return (Array.isArray(videos) ? videos : []).filter((item) => isPublicAudioRecord(item) && item.id && (item.category === 'humanities' || item.attractionId) && item.accessUrl).map((item) => ({
    ...item,
    category: item.category === 'humanities' ? 'humanities' : 'attraction',
    albumId: clean(item.albumId || item.album || ''),
    albumTitle: clean(item.albumTitle || item.albumName || ''),
    albumTitleTw: clean(item.albumTitleTw || item.albumNameTw || ''),
    albumTitleEn: clean(item.albumTitleEn || item.albumNameEn || ''),
    albumDescription: clean(item.albumDescription || item.albumSummary || ''),
    albumDescriptionTw: clean(item.albumDescriptionTw || item.albumSummaryTw || ''),
    albumDescriptionEn: clean(item.albumDescriptionEn || item.albumSummaryEn || ''),
    albumCover: mapManagedImage(item.albumCover || item.albumImage || ''),
    albumSort: Number.isFinite(Number(item.albumSort)) ? Number(item.albumSort) : 0,
    section: clean(item.section || item.sectionId || item.sectionKey || ''),
    sectionTitle: clean(item.sectionTitle || item.sectionName || ''),
    sectionTitleTw: clean(item.sectionTitleTw || item.sectionNameTw || ''),
    sectionTitleEn: clean(item.sectionTitleEn || item.sectionNameEn || ''),
    sectionSort: Number.isFinite(Number(item.sectionSort)) ? Number(item.sectionSort) : 0,
    episode: Number.isFinite(Number(item.episode)) ? Number(item.episode) : 0,
    episodeSort: Number.isFinite(Number(item.episodeSort)) ? Number(item.episodeSort) : 0,
    sort: Number.isFinite(Number(item.sort)) ? Number(item.sort) : 0,
    title: clean(item.title),
    titleTw: clean(item.titleTw),
    titleEn: clean(item.titleEn),
    description: clean(item.description),
    descriptionTw: clean(item.descriptionTw),
    descriptionEn: clean(item.descriptionEn),
    cover: mapManagedImage(item.cover || item.image),
    durationSeconds: Number(item.durationSeconds) || 0,
    accessUrl: /^https:\/\//i.test(item.accessUrl) ? item.accessUrl : (item.accessUrl.startsWith('/') ? item.accessUrl : '')
  })).filter((item) => item.title && item.accessUrl);
}

function adaptGuideVideoAlbums(albums) {
  const clean = (value) => typeof value === 'string' ? value.trim() : '';
  const text = (value) => clean(value);
  return (Array.isArray(albums) ? albums : []).filter((item) => isPublicAudioRecord(item) && item.id).map((album) => ({
    ...album,
    id: clean(album.id || album.albumId),
    sort: Number.isFinite(Number(album.sort ?? album.albumSort)) ? Number(album.sort ?? album.albumSort) : 0,
    status: clean(album.status || 'published'),
    cover: mapManagedImage(album.cover || album.image || album.albumCover || ''),
    title: text(album.title || album.name || album.albumTitle || ''),
    titleTw: text(album.titleTw || album.nameTw || album.albumTitleTw || ''),
    titleEn: text(album.titleEn || album.nameEn || album.albumTitleEn || ''),
    description: text(album.description || album.summary || album.albumDescription || ''),
    descriptionTw: text(album.descriptionTw || album.summaryTw || album.albumDescriptionTw || ''),
    descriptionEn: text(album.descriptionEn || album.summaryEn || album.albumDescriptionEn || ''),
    sections: (Array.isArray(album.sections) ? album.sections : []).map((section, index) => ({
      key: clean(section && (section.key || section.id || section.section || section.sectionId)),
      title: text(section && (section.title || section.name || '')),
      titleTw: text(section && (section.titleTw || section.nameTw || '')),
      titleEn: text(section && (section.titleEn || section.nameEn || '')),
      sort: Number.isFinite(Number(section && section.sort)) ? Number(section.sort) : index
    })).filter((section) => section.key),
    videos: adaptGuideVideos(album.videos || [])
  })).filter((album) => album.id && album.title);
}

function adaptAttractions(remoteAttractions) {
  return (Array.isArray(remoteAttractions) ? remoteAttractions : []).filter(isPublicRecord).map((item) => ({
    ...item,
    sizeLabel: item.sizeLabel || item.scale || '大型',
    image: mapImage(item.image),
    onlineCoverImage: mapManagedImage(item.onlineCoverImage),
    expertCoverImage: mapManagedImage(item.expertCoverImage),
    shareTitle: typeof item.shareTitle === 'string' ? item.shareTitle.trim() : '',
    shareImage: mapManagedImage(item.shareImage),
    videoUrl: item.videoUrl || item.video || '',
    videoDuration: Number(item.videoDuration || item.durationSeconds || 0) || 0,
    videoTrialSeconds: Number(item.videoTrialSeconds || item.trialSeconds || 0) || 0,
    expertVideoUrl: item.expertVideoUrl || (item.expertVideo && item.expertVideo.url) || '',
    expertVideoCover: item.expertVideoCover || (item.expertVideo && item.expertVideo.cover) || '',
    expertVideoDuration: Number(item.expertVideoDuration || item.expertVideo?.duration || 0) || 0,
    expertVideoTrialSeconds: Number(item.expertVideoTrialSeconds || item.expertVideo?.trialSeconds || 0) || 0,
    paidContent: item.paidContent || {},
    logo: mapImage(item.logo),
    highlights: (item.highlights || []).map((h) =>
      typeof h === 'string' ? { name: h, desc: '', image: '' } : { ...h, image: mapManagedImage(h.image) }
    ),
    visitorInfo: { ...(item.visitorInfo || {}), mapImage: mapManagedImage(item.visitorInfo && item.visitorInfo.mapImage) },
    visitorInfoSections: (Array.isArray(item.visitorInfoSections) ? item.visitorInfoSections : []).map((section, index) => ({
      ...section,
      sort: Number.isFinite(Number(section && section.sort)) ? Number(section.sort) : index,
      map: section && section.map && typeof section.map === 'object' ? { ...section.map, image: mapManagedImage(section.map.image) } : {}
    })).sort((a, b) => a.sort - b.sort),
    customSections: (Array.isArray(item.customSections) ? item.customSections : []).filter(isPublished).map((section, index) => ({
      ...section,
      sort: Number.isFinite(Number(section && section.sort)) ? Number(section.sort) : index,
      map: section && section.map && typeof section.map === 'object' ? { ...section.map, image: mapManagedImage(section.map.image) } : {}
    })).sort((a, b) => a.sort - b.sort),
    guide: { ...(item.guide || {}), mapImage: mapManagedImage(item.guide && item.guide.mapImage) },
    exhibits: (Array.isArray(item.exhibits) ? item.exhibits : []).filter(isPublished).map((point) => ({ ...point, image: mapManagedImage(point.image) })),
    routes: (Array.isArray(item.routes) ? item.routes : []).filter(isPublished).map((route) => ({
      ...route,
      // 路线页同样使用后台地图，私有接口路径必须原样保留。
      mapImage: mapManagedImage(route && route.mapImage),
      mapUrl: typeof (route && route.mapUrl) === 'string' ? route.mapUrl.trim() : ''
    })),
    audioGuides: (Array.isArray(item.audioGuides) ? item.audioGuides : [])
      .filter((track) => isPublicAudioRecord(track) && track.id && ['route', 'online', 'expert'].includes(track.category) &&
        String(track.attractionId) === String(item.id) && !track.albumId && (track.previewUrl || track.isDemo === true))
      .map((track) => ({ ...track, cover: mapManagedImage(track.cover) }))
  }));
}

// 后端 sampleItineraries → 页面所需参考行程结构
function adaptSampleTrips(remoteTrips) {
  return (Array.isArray(remoteTrips) ? remoteTrips : []).filter(isPublicRecord).map((trip) => ({
    id: trip.id,
    type: 'reference',
    title: trip.title || trip.name,
    // 首页卡片使用 name；兼容 Website 现有的 title 字段。
    name: trip.name || trip.title,
    img: mapImage(trip.cover),
    days: trip.days,
    highlights: trip.summary,
    tag: trip.tag || (Array.isArray(trip.tags) ? trip.tags.join(' · ') : trip.tags) || '',
    crowd: trip.crowd || '',
    schedule: (trip.itinerary || []).map((day) => ({
      day: day.day,
      city: day.city,
      entries: [{ period: '', text: (day.title ? day.title + '\n' : '') + (day.desc || ''), attractionIds: day.attractionIds || [] }]
    }))
  }));
}

function adaptDestinationCategories(remoteCategories) {
  if (!Array.isArray(remoteCategories) || !remoteCategories.length) return [];
  return remoteCategories
    .filter((category) => category && category.enabled !== false && typeof category.key === 'string' && category.key.trim())
    .map((category, index) => ({
      key: category.key.trim(),
      name: category.name || '',
      nameTw: category.nameTw || '',
      nameEn: category.nameEn || '',
      sort: Number.isFinite(Number(category.sort)) ? Number(category.sort) : index
    }))
    .sort((a, b) => a.sort - b.sort);
}

// 首页 Hero：图片、眉标题、主标题和描述全部来自后端 home，不使用本地文案/图片。
function adaptHome(remoteHome) {
  const home = remoteHome && typeof remoteHome === 'object' ? remoteHome : {};
  const banners = Array.isArray(home.banners) ? home.banners : [];
  const audioPreview = home.audioPreview && typeof home.audioPreview === 'object' && !Array.isArray(home.audioPreview) ? home.audioPreview : null;
  const audioText = (key) => audioPreview && typeof audioPreview[key] === 'string' ? audioPreview[key].trim() : '';
  return {
    // 只保留公开试听元数据，不透传完整原视频或私有签名字段。
    audioPreview: audioPreview ? {
      enabled: audioPreview.enabled !== false,
      kind: audioText('kind'),
      sourceVideoId: audioText('sourceVideoId'),
      // 录制类试听用 sourceAudioId；不透传就只剩空 id，首页会判定为无音源。
      sourceAudioId: audioText('sourceAudioId'),
      attractionId: audioText('attractionId'),
      previewUrl: audioText('previewUrl'),
      previewSeconds: Number.isFinite(Number(audioPreview.previewSeconds)) ? Number(audioPreview.previewSeconds) : 0
    } : null,
    eyebrow: typeof home.eyebrow === 'string' ? home.eyebrow.trim() : '',
    title: typeof home.title === 'string' ? home.title.trim() : '',
    description: typeof home.description === 'string' ? home.description.trim() : '',
    banners: banners
      .filter((item) => item && item.enabled === true && typeof item.image === 'string' && item.image.trim())
      .map((item, index) => ({
        id: String(item.id || 'home-hero-' + index),
        img: mapManagedImage(item.image),
        title: typeof item.title === 'string' ? item.title.trim() : '',
        description: typeof item.description === 'string' ? item.description.trim() : '',
        alt: typeof item.alt === 'string' ? item.alt.trim() : '',
        // 仅支持站内 attraction:/guide-video:/guide-video-album:/video:/album: 跳转；其他 link 一律忽略，不外链。
        link: /^(attraction:[\w-]+|guide-video-album:[\w-]+|guide-video:[\w-]+|video:[\w-]+:[\w-]+|album:[\w-]+)$/.test(typeof item.link === 'string' ? item.link.trim() : '') ? item.link.trim() : '',
        sort: Number.isFinite(Number(item.sort)) ? Number(item.sort) : index
      }))
      .filter((item) => item.img)
      .sort((a, b) => a.sort - b.sort)
  };
}

function adaptHeritageGuideBanners(remoteBanners) {
  return (Array.isArray(remoteBanners) ? remoteBanners : [])
    .filter((item) => item && item.enabled === true && typeof item.image === 'string' && item.image.trim())
    .map((item, index) => ({
      id: String(item.id || 'heritage-guide-banner-' + index),
      img: mapManagedImage(item.image),
      title: typeof item.title === 'string' ? item.title.trim() : '',
      description: typeof item.description === 'string' ? item.description.trim() : '',
      alt: typeof item.alt === 'string' ? item.alt.trim() : '',
      sort: Number.isFinite(Number(item.sort)) ? Number(item.sort) : index
    }))
    .filter((item) => item.img)
    .sort((a, b) => a.sort - b.sort);
}

const MINI_PROGRAM_SERVICE_KEYS = new Set(['customization', 'guide', 'vehicle', 'knowledge', 'business', 'travel-guide']);

function adaptMiniProgramServiceEntries(remoteEntries) {
  return (Array.isArray(remoteEntries) ? remoteEntries : [])
    .filter((item) => item && item.enabled !== false && MINI_PROGRAM_SERVICE_KEYS.has(item.key))
    .map((item, index) => ({
      id: String(item.id || item.key),
      key: item.key,
      title: item.title && typeof item.title === 'object' ? { ...item.title } : {},
      subtitle: item.subtitle && typeof item.subtitle === 'object' ? { ...item.subtitle } : {},
      iconImage: mapManagedImage(item.iconImage),
      sort: Number.isFinite(Number(item.sort)) ? Number(item.sort) : index
    }))
    .filter((item) => item.iconImage)
    .sort((a, b) => a.sort - b.sort);
}

function getMiniProgramServiceEntries(source, locale = 'zh-CN') {
  const data = getContent(source);
  const localeKey = locale === 'zh-TW' ? 'zh-TW' : locale === 'en' ? 'en' : 'zh-CN';
  const textForLocale = (value) => {
    if (!value || typeof value !== 'object') return '';
    return String(value[localeKey] || value['zh-CN'] || value.en || value['zh-TW'] || '').trim();
  };
  return (data.miniprogramServiceEntries || []).map((item) => ({
    ...item,
    label: textForLocale(item.title),
    desc: textForLocale(item.subtitle)
  })).filter((item) => item.label && item.desc);
}

// 后台「在地用车」板块：字段缺失（旧接口）时返回 null，由页面显示待配置占位，不用本地文案冒充。
function adaptVehicleOptionList(remoteOptions) {
  return (Array.isArray(remoteOptions) ? remoteOptions : [])
    .filter((item) => item && item.enabled !== false && String(item.label || '').trim())
    .map((item) => ({
      id: String(item.id === undefined || item.id === null ? '' : item.id).trim(),
      label: String(item.label || '').trim(),
      labelTw: String(item.labelTw || '').trim(),
      labelEn: String(item.labelEn || '').trim(),
      sort: Number.isFinite(Number(item.sort)) ? Number(item.sort) : 0
    }))
    .sort((a, b) => a.sort - b.sort);
}

function adaptVehicleTextList(value) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim());
}

// 表单 UI 文案与开关：可选子对象，缺失时页面回退本地 i18n 与默认值。
const VEHICLE_FORM_TEXT_KEYS = ['title', 'tip', 'dateLabel', 'durationLabel', 'vehicleLabel', 'peopleLabel', 'routeLabel', 'contactLabel', 'submitLabel', 'routePlaceholder', 'phonePlaceholder', 'wechatPlaceholder'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value) {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function adaptVehicleForm(remote) {
  if (!remote || typeof remote !== 'object') return null;
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const form = {
    contactPhone: remote.contactPhone !== false,
    contactWechat: remote.contactWechat !== false,
    routeRequired: remote.routeRequired !== false,
    dateStart: text(remote.dateStart) || 'today',
    dateEnd: text(remote.dateEnd)
  };
  for (const key of VEHICLE_FORM_TEXT_KEYS) {
    form[key] = text(remote[key]);
    form[key + 'Tw'] = text(remote[key + 'Tw']);
    form[key + 'En'] = text(remote[key + 'En']);
  }
  // 至少保留一种联系方式，避免表单无法提交。
  if (!form.contactPhone && !form.contactWechat) form.contactPhone = true;
  if (form.dateStart !== 'today' && !isIsoDate(form.dateStart)) form.dateStart = 'today';
  if (form.dateEnd && !isIsoDate(form.dateEnd)) form.dateEnd = '';
  if (form.dateEnd && form.dateStart !== 'today' && form.dateEnd < form.dateStart) form.dateEnd = '';
  return form;
}

function adaptVehicleService(remote) {
  if (!remote || typeof remote !== 'object') return null;
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const options = remote.options && typeof remote.options === 'object' ? remote.options : {};
  return {
    enabled: remote.enabled !== false,
    sort: Number.isFinite(Number(remote.sort)) ? Number(remote.sort) : 0,
    title: text(remote.title), titleTw: text(remote.titleTw), titleEn: text(remote.titleEn),
    subtitle: text(remote.subtitle), subtitleTw: text(remote.subtitleTw), subtitleEn: text(remote.subtitleEn),
    description: text(remote.description), descriptionTw: text(remote.descriptionTw), descriptionEn: text(remote.descriptionEn),
    tags: adaptVehicleTextList(remote.tags), tagsTw: adaptVehicleTextList(remote.tagsTw), tagsEn: adaptVehicleTextList(remote.tagsEn),
    note: text(remote.note), noteTw: text(remote.noteTw), noteEn: text(remote.noteEn),
    disclaimer: text(remote.disclaimer), disclaimerTw: text(remote.disclaimerTw), disclaimerEn: text(remote.disclaimerEn),
    images: adaptVehicleTextList(remote.images).map(mapManagedImage),
    form: adaptVehicleForm(remote.form),
    options: {
      vehicle: adaptVehicleOptionList(options.vehicle),
      duration: adaptVehicleOptionList(options.duration),
      people: adaptVehicleOptionList(options.people)
    }
  };
}

function adaptDestinations(remoteDestinations) {
  return (Array.isArray(remoteDestinations) ? remoteDestinations : []).filter(isPublicRecord).map((destination) => ({
    id: destination.id,
    cityId: typeof destination.cityId === 'string' ? destination.cityId.trim() : '',
    attractionId: typeof destination.attractionId === 'string' ? destination.attractionId.trim() : '',
    attractionIds: Array.isArray(destination.attractionIds)
      ? destination.attractionIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())
      : (typeof destination.attractionId === 'string' && destination.attractionId.trim() ? [destination.attractionId.trim()] : []),
    name: destination.name,
    en: destination.en,
    img: mapManagedImage(destination.image),
    type: typeof destination.type === 'string' ? destination.type.trim() : '',
    // 后台可配排序权重（小在前）与角标分类；文字/图标由 settings.destinationBadges 配置，同时配置时热门优先。
    sort: Number.isFinite(Number(destination.sort)) ? Number(destination.sort) : null,
    featured: destination.featured === true,
    hiddenGem: destination.hiddenGem === true
  }));
}

function adaptCountries(remoteCountries) {
  const countries = Array.isArray(remoteCountries) && remoteCountries.length ? remoteCountries : [DEFAULT_COUNTRY];
  return countries.filter((item) => item.enabled !== false).map((item) => ({ ...item, heroImage: mapGuideImage(item.heroImage) }));
}

function adaptGuides(remoteGuides) {
  return (remoteGuides || []).filter((item) => item.enabled !== false).map((item) => ({
    ...item,
    avatar: mapGuideImage(item.avatar, '/assets/images/guide/richard-avatar.jpg'),
    fullImage: mapGuideImage(item.fullImage, '/assets/images/guide/richard-full.jpg'),
    path: '/pages/guide/guide?id=' + encodeURIComponent(item.id)
  }));
}

function getSelectedCountryId() {
  const stored = wx.getStorageSync(COUNTRY_STORAGE_KEY);
  return typeof stored === 'string' && stored ? stored : DEFAULT_COUNTRY_ID;
}

function setSelectedCountryId(countryId) {
  const next = String(countryId || DEFAULT_COUNTRY_ID);
  wx.setStorageSync(COUNTRY_STORAGE_KEY, next);
  const app = getApp();
  if (app && app.globalData) app.globalData.countryId = next;
  cache = null;
  remoteLoaded = false;
  fetching = null;
  loadState = { source: 'local', status: 'initial', reason: '' };
  return next;
}

function countryName(country, locale) {
  if (!country) return '';
  if (locale === 'en') return country.nameEn || country.name || country.id;
  if (locale === 'zh-TW') return country.nameTw || country.name || country.id;
  return country.name || country.nameTw || country.nameEn || country.id;
}

function adaptShareCards(list) {
  if (!Array.isArray(list)) return [];
  // 后台按页面路径配置转发卡；route 只保留路径部分，忽略查询串和末尾斜杠。
  return list.filter((item) => item && typeof item === 'object').map((item) => ({
    route: String(item.route || item.page || '').split('?')[0].replace(/\/+$/, ''),
    title: typeof item.title === 'string' ? item.title.trim() : '',
    titleTw: typeof item.titleTw === 'string' ? item.titleTw.trim() : '',
    titleEn: typeof item.titleEn === 'string' ? item.titleEn.trim() : '',
    description: typeof item.description === 'string' ? item.description.trim() : '',
    descriptionTw: typeof item.descriptionTw === 'string' ? item.descriptionTw.trim() : '',
    descriptionEn: typeof item.descriptionEn === 'string' ? item.descriptionEn.trim() : '',
    image: mapManagedImage(item.image || item.cover || ''),
    sort: Number(item.sort) || 0,
    status: item.status || 'published'
  })).filter((item) => item.route.indexOf('/') === 0 && item.status !== 'draft').sort((a, b) => a.sort - b.sort);
}

function getShareCard(list, route) {
  const target = String(route || '').split('?')[0].replace(/\/+$/, '');
  const cards = Array.isArray(list) ? list : [];
  return cards.find((card) => card.route === target) || null;
}

function localizeShareCard(card, locale = 'zh-CN') {
  if (!card) return null;
  const suffix = guideVideoLocaleSuffix(locale);
  return {
    route: card.route,
    title: card['title' + suffix] || card.title || '',
    description: card['description' + suffix] || card.description || '',
    image: card.image || ''
  };
}

function adaptServiceFlow(remote) {
  const fees = remote && remote.fees;
  if (!Array.isArray(fees) || fees.length !== 4) return null;
  const amounts = Array.from(fees);
  if (!amounts.every((amount) => Number.isSafeInteger(amount) && amount > 0)) return null;
  const tiers = Array.isArray(remote && remote.plannerDepositTiers) && remote.plannerDepositTiers.length === 4
    ? remote.plannerDepositTiers.map((tier) => {
      if (!tier || typeof tier !== 'object') return null;
      const copy = {};
      ['id', 'label', 'title', 'intro', 'purposeTitle', 'purpose'].forEach((field) => {
        if (typeof tier[field] === 'string' && tier[field].trim()) copy[field] = tier[field].trim();
      });
      return copy;
    })
    : null;
  return { fees: amounts, plannerDepositTiers: tiers };
}

function fetchContent() {
  if (fetching) return fetching;
  const app = getApp();
  const base = (app && app.globalData && app.globalData.apiBase) || 'https://sy-greece.com';
  const countryId = getSelectedCountryId();
  fetching = new Promise((resolve) => {
    wx.request({
      url: base + '/api/content?country=' + encodeURIComponent(countryId) + '&includeAttractionDetails=false',
      method: 'GET',
      timeout: 8000,
      success: (res) => {
        if (res.statusCode === 200 && hasRemoteContract(res.data)) {
          cache = {
            countryId,
            settings: res.data.settings || {},
            travelGuide: res.data.travelGuide && typeof res.data.travelGuide === 'object' && !Array.isArray(res.data.travelGuide) ? res.data.travelGuide : null,
            countries: adaptCountries(res.data.countries),
            guides: adaptGuides(res.data.guides),
            cities: adaptCities(res.data.cities),
            attractions: adaptAttractions(res.data.attractions),
            audioAlbums: adaptAudioAlbums(res.data.audioAlbums),
            guideVideos: adaptGuideVideos(res.data.guideVideos),
            guideVideoAlbums: adaptGuideVideoAlbums(res.data.guideVideoAlbums || res.data.guideVideoAlbumList || []),
            shareCards: adaptShareCards(res.data.shareCards || (res.data.settings && res.data.settings.shareCards) || []),
            sampleItineraries: adaptSampleTrips(res.data.sampleItineraries),
            destinations: adaptDestinations(res.data.destinations),
            destinationCategories: adaptDestinationCategories(res.data.destinationCategories),
            heritageGuideBanners: adaptHeritageGuideBanners(res.data.heritageGuideBanners),
            miniprogramServiceEntries: adaptMiniProgramServiceEntries(res.data.miniprogramServiceEntries),
            serviceFlow: adaptServiceFlow(res.data.serviceFlow),
            vehicleService: adaptVehicleService(res.data.vehicleService),
            attractionDetailPage: res.data.attractionDetailPage && typeof res.data.attractionDetailPage === 'object' ? res.data.attractionDetailPage : null,
            home: adaptHome(res.data.home)
          };
          if (app && app.globalData) app.globalData.contentSettings = res.data.settings || {};
          // 分享卡在页面事件里同步读取，不依赖页面是否已缓存内容。
          if (app && app.globalData) app.globalData.shareCards = cache.shareCards;
          remoteLoaded = true;
          loadState = { source: 'remote', status: 'ready', reason: '' };
          resolve({ data: cache, state: loadState });
          return;
        }
        // HTTP 200 但缺少必需字段是生产契约错误，不能静默使用本地镜像掩盖。
        cache = EMPTY_CONTENT;
        remoteLoaded = false;
        loadState = { source: 'error', status: 'contract-error', reason: 'contract', statusCode: res.statusCode };
        notifyFallback(loadState);
        resolve({ data: EMPTY_CONTENT, state: loadState });
      },
      fail: () => {
        cache = { ...local.getContent(), countryId, countries: [DEFAULT_COUNTRY], guides: [] };
        remoteLoaded = false;
        loadState = { source: 'local', status: 'fallback', reason: 'offline' };
        notifyFallback(loadState);
        resolve({ data: cache, state: loadState });
      }
    });
  });
  // 完成后再释放去重锁，不能在请求尚未完成时用零延时定时器释放。
  const pending = fetching;
  pending.then(() => { if (fetching === pending) fetching = null; });
  return pending;
}

// 页面统一入口：options.success 回调形式（与现有页面代码风格一致）
// forceRefresh=true 时忽略内存缓存，重新拉取后端最新内容（后台修改导游信息后即时同步）。
function loadContent(success, forceRefresh) {
  if (!forceRefresh && remoteLoaded && cache) {
    success(cache, loadState);
    return;
  }
  fetchContent().then((result) => success(result.data, result.state));
}

function getContent(source) {
  if (source) return source;
  if (loadState.status === 'contract-error') return EMPTY_CONTENT;
  return remoteLoaded && cache ? cache : { ...local.getContent(), countries: [DEFAULT_COUNTRY], guides: [] };
}

function getCountries(source) {
  return getContent(source).countries || [DEFAULT_COUNTRY];
}

function getVehicleService(source) {
  return getContent(source).vehicleService || null;
}

function getGuides(source) {
  return getContent(source).guides || [];
}

function getGuide(id, source) {
  return getGuides(source).find((item) => item.id === id) || null;
}

// ===== 同步查询（本地镜像兜底，接口数据到达后走内存缓存） =====
const INACTIVE_CITY_STATUSES = new Set(['disabled', 'inactive', 'archived', 'draft']);

function isActiveCity(city) {
  if (!city || city.enabled === false) return false;
  const status = String(city.status || '').trim().toLowerCase();
  return !INACTIVE_CITY_STATUSES.has(status);
}

function getCities(source) {
  const data = getContent(source);
  return data.cities.filter(isActiveCity).map((city) => ({
    ...city,
    count: data.attractions.filter((item) => item.city === city.id).length
  }));
}

function getAttractionsByCity(cityId, source) {
  const data = getContent(source);
  if (!cityId || cityId === 'all') return data.attractions;
  return data.attractions.filter((item) => item.city === cityId);
}

function getAttractions(source) {
  return getAttractionsByCity('all', source);
}

function getAttractionsByIds(ids, source) {
  if (!Array.isArray(ids)) return [];
  const byId = new Map(getContent(source).attractions.map((item) => [item.id, item]));
  return ids
    .filter((id) => typeof id === 'string' && id)
    .map((id) => byId.get(id) || null)
    .filter(Boolean);
}

function getDestinationByCity(cityId, source) {
  const data = getContent(source);
  if (!cityId) return null;
  const explicit = (data.destinations || []).find((item) => item && item.cityId === cityId);
  if (explicit) return explicit;
  // 兼容旧接口：仅接受目的地 id 与城市 id 完全一致，不按名称或数组位置猜测。
  const cityIds = new Set(getCities(data).map((city) => city.id));
  return (data.destinations || []).find((item) => item && !item.cityId && item.id === cityId && cityIds.has(item.id)) || null;
}

function getAttraction(id, source) {
  return getContent(source).attractions.find((item) => item.id === id) || null;
}

function getAudioAlbums(source) {
  return getContent(source).audioAlbums || [];
}

function getGuideVideos(source, attractionId) {
  const videos = getContent(source).guideVideos || [];
  if (!attractionId) return [];
  return videos.filter((item) => item.category !== 'humanities' && String(item.attractionId) === String(attractionId));
}

function guideVideoLocaleSuffix(locale) {
  return locale === 'en' ? 'En' : locale === 'zh-TW' ? 'Tw' : '';
}

function guideVideoText(item, key, locale = 'zh-CN') {
  if (!item) return '';
  const suffix = guideVideoLocaleSuffix(locale);
  return item[key + suffix] || item[key] || '';
}

function guideVideoDisplayDuration(seconds) {
  const total = Math.floor(Number(seconds));
  return total > 0 ? Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0') : '';
}

function localizeGuideVideo(item, locale = 'zh-CN') {
  return {
    ...item,
    displayTitle: guideVideoText(item, 'title', locale),
    displayDescription: guideVideoText(item, 'description', locale),
    displayDuration: guideVideoDisplayDuration(item.durationSeconds)
  };
}

function humanitiesGuideVideos(source) {
  return (getContent(source).guideVideos || []).filter((item) => item.category === 'humanities');
}

function guideVideoAlbumKey(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function guideVideoNumber(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

function buildHumanitiesAlbum(source, albumId, locale = 'zh-CN') {
  const content = getContent(source);
  const key = guideVideoAlbumKey(albumId) || 'humanities';
  const meta = (content.guideVideoAlbums || []).find((album) => String(album.id) === key) || {};
  const explicitAlbum = Boolean(meta.id);
  const albumMember = (video) => {
    if (!video || video.category !== 'humanities') return false;
    const memberId = guideVideoAlbumKey(video.albumId) || 'humanities';
    return memberId === key;
  };
  const topVideos = (content.guideVideos || []).filter(albumMember);
  // 漫游希腊只承载博主人文视频；显式专辑也不能混入真人景点讲解。
  const fallbackVideos = (meta.videos || []).filter((video) => explicitAlbum
    ? video && video.category === 'humanities'
    : albumMember(video));
  const merged = new Map();
  fallbackVideos.forEach((video) => merged.set(String(video.id), video));
  topVideos.forEach((video) => merged.set(String(video.id), video));
  const videos = Array.from(merged.values()).map((video) => localizeGuideVideo(video, locale));
  if (!videos.length) return null;

  const sectionDefs = (Array.isArray(meta.sections) ? meta.sections : []).map((section, index) => ({
    key: guideVideoAlbumKey(section && section.key),
    raw: section || {},
    sort: guideVideoNumber(section && section.sort) || index
  })).filter((section) => section.key);
  const sectionIndex = new Map(sectionDefs.map((section, index) => [section.key, index]));
  const rawBySection = new Map();
  videos.forEach((video) => {
    const sectionKey = guideVideoAlbumKey(video.section);
    if (sectionKey && !rawBySection.has(sectionKey)) {
      rawBySection.set(sectionKey, { title: video.sectionTitle || '', titleTw: video.sectionTitleTw || '', titleEn: video.sectionTitleEn || '' });
    }
  });
  const keyedSections = Array.from(new Set(videos.map((video) => guideVideoAlbumKey(video.section)).filter(Boolean)));
  if (keyedSections.length) {
    if (videos.some((video) => !guideVideoAlbumKey(video.section)) && !sectionIndex.has('')) {
      sectionDefs.unshift({ key: '', raw: { title: '' }, sort: -1 });
      sectionIndex.clear();
      sectionDefs.forEach((section, index) => sectionIndex.set(section.key, index));
    }
    keyedSections.forEach((sectionKey) => {
      if (!sectionIndex.has(sectionKey)) {
        sectionIndex.set(sectionKey, sectionDefs.length);
        sectionDefs.push({ key: sectionKey, raw: rawBySection.get(sectionKey) || { title: sectionKey }, sort: sectionDefs.length });
      }
    });
  }

  videos.sort((a, b) => {
    const sectionA = sectionIndex.has(guideVideoAlbumKey(a.section)) ? sectionIndex.get(guideVideoAlbumKey(a.section)) : sectionDefs.length;
    const sectionB = sectionIndex.has(guideVideoAlbumKey(b.section)) ? sectionIndex.get(guideVideoAlbumKey(b.section)) : sectionDefs.length;
    if (sectionA !== sectionB) return sectionA - sectionB;
    const episodeA = guideVideoNumber(a.episode);
    const episodeB = guideVideoNumber(b.episode);
    if (episodeA !== episodeB) return episodeA - episodeB;
    const episodeSortA = guideVideoNumber(a.episodeSort);
    const episodeSortB = guideVideoNumber(b.episodeSort);
    if (episodeSortA !== episodeSortB) return episodeSortA - episodeSortB;
    const sectionSortA = guideVideoNumber(a.sectionSort);
    const sectionSortB = guideVideoNumber(b.sectionSort);
    if (sectionSortA !== sectionSortB) return sectionSortA - sectionSortB;
    const sortA = guideVideoNumber(a.sort);
    const sortB = guideVideoNumber(b.sort);
    if (sortA !== sortB) return sortA - sortB;
    return String(a.displayTitle || '').localeCompare(String(b.displayTitle || ''));
  });

  const sections = sectionDefs.map((section) => {
    const episodes = videos.filter((video) => guideVideoAlbumKey(video.section) === section.key);
    return {
      key: section.key,
      title: section.raw.title || '',
      titleTw: section.raw.titleTw || '',
      titleEn: section.raw.titleEn || '',
      sort: section.sort,
      displayTitle: guideVideoText(section.raw, 'title', locale) || (section.key || ''),
      episodes
    };
  }).filter((section) => section.episodes.length);

  const durationSeconds = videos.reduce((sum, video) => sum + guideVideoNumber(video.durationSeconds), 0);
  const firstVideo = videos[0] || {};
  const title = guideVideoText(meta, 'title', locale) || guideVideoText(firstVideo, 'albumTitle', locale) || guideVideoText(firstVideo, 'title', locale) || '';
  const description = guideVideoText(meta, 'description', locale) || guideVideoText(firstVideo, 'albumDescription', locale) || guideVideoText(firstVideo, 'description', locale) || '';
  return {
    id: key,
    albumId: key,
    sort: guideVideoNumber(meta.sort) || guideVideoNumber(firstVideo.albumSort),
    status: meta.status || 'published',
    cover: meta.cover || firstVideo.albumCover || firstVideo.cover || '',
    title: meta.title || firstVideo.albumTitle || '',
    titleTw: meta.titleTw || firstVideo.albumTitleTw || '',
    titleEn: meta.titleEn || firstVideo.albumTitleEn || '',
    description: meta.description || firstVideo.albumDescription || '',
    descriptionTw: meta.descriptionTw || firstVideo.albumDescriptionTw || '',
    descriptionEn: meta.descriptionEn || firstVideo.albumDescriptionEn || '',
    displayTitle: title,
    displayDescription: description,
    episodeCount: videos.length,
    sectionCount: sections.filter((section) => section.episodes.length).length,
    durationSeconds,
    displayDuration: guideVideoDisplayDuration(durationSeconds),
    sections,
    episodes: videos
  };
}

function getHumanitiesAlbums(source, locale = 'zh-CN') {
  const content = getContent(source);
  const ids = [];
  const seen = new Set();
  const add = (value) => {
    const id = guideVideoAlbumKey(value) || 'humanities';
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };
  (content.guideVideoAlbums || []).forEach((album) => album && album.id && add(album.id));
  humanitiesGuideVideos(source).forEach((video) => add(video.albumId));
  return ids
    .map((id) => buildHumanitiesAlbum(source, id, locale))
    .filter(Boolean)
    .sort((a, b) => (guideVideoNumber(a.sort) - guideVideoNumber(b.sort)) || String(a.displayTitle || '').localeCompare(String(b.displayTitle || '')))
    .map((album) => {
      const { episodes, sections, ...summary } = album;
      const searchText = [album.displayTitle, album.displayDescription]
        .concat((sections || []).map((section) => section.displayTitle))
        .concat((episodes || []).reduce((list, video) => list.concat([video.displayTitle, video.displayDescription]), []))
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return {
        ...summary,
        searchText,
        sections: (sections || []).map((section) => ({
          key: section.key,
          title: section.title,
          titleTw: section.titleTw,
          titleEn: section.titleEn,
          sort: section.sort,
          displayTitle: section.displayTitle,
          episodeCount: (section.episodes || []).length
        }))
      };
    });
}

function getGuideVideoAlbum(source, albumIdOrVideoId, locale = 'zh-CN') {
  const content = getContent(source);
  const key = guideVideoAlbumKey(albumIdOrVideoId);
  if (!key) return null;
  const hasAlbumMeta = (content.guideVideoAlbums || []).some((album) => String(album.id) === key);
  if (hasAlbumMeta) return buildHumanitiesAlbum(source, key, locale);
  const video = humanitiesGuideVideos(source).find((item) => String(item.id) === key);
  if (video) return buildHumanitiesAlbum(source, guideVideoAlbumKey(video.albumId) || 'humanities', locale);
  return buildHumanitiesAlbum(source, key, locale);
}

function getHumanitiesFilms(source, locale = 'zh-CN') {
  return humanitiesGuideVideos(source)
    .slice().sort((a, b) => guideVideoNumber(a.sort) - guideVideoNumber(b.sort))
    .map((item) => localizeGuideVideo(item, locale));
}

// 景点关联条目：带出封面图，供行程页渲染缩略图；找不到的 id 直接丢弃。
function getAttractionNames(ids, source) {
  if (!Array.isArray(ids)) return [];
  const data = getContent(source);
  return ids.map((id) => {
    const item = data.attractions.find((a) => a.id === id);
    return item ? { id, name: item.name, image: item.image || '' } : null;
  }).filter(Boolean);
}

function getReferenceList(source) {
  return getContent(source).sampleItineraries;
}

function getHomeDestinations(source, locale, fallbackLabels) {
  const data = getContent(source);
  const destinations = data.destinations || [];
  const defaultBadgeTexts = locale === 'en'
    ? { featured: 'Popular', hiddenGem: 'Hidden gem' }
    : locale === 'zh-TW'
      ? { featured: '熱門', hiddenGem: '小眾' }
      : { featured: '热门', hiddenGem: '小众' };
  const badgeSettings = (data.settings && data.settings.destinationBadges) || {};
  const badgeTextField = locale === 'en' ? 'textEn' : locale === 'zh-TW' ? 'textTw' : 'text';
  const badges = {};
  Object.keys(defaultBadgeTexts).forEach((kind) => {
    const config = badgeSettings[kind] || {};
    const configuredText = [config[badgeTextField], config.text].find((value) => typeof value === 'string' && value.trim());
    badges[kind] = {
      text: configuredText ? configuredText.trim() : defaultBadgeTexts[kind],
      icon: mapManagedImage(config.icon)
    };
  });
  const remoteCategories = Array.isArray(data.destinationCategories) && data.destinationCategories.length
    ? data.destinationCategories
    : FALLBACK_DESTINATION_CATEGORIES;
  const labels = fallbackLabels || { culture: '文明溯源', island: '海岛度假' };
  // 防御性过滤：无论缓存是否经历过 adaptDestinationCategories，都在此排除禁用分类，
  // 确保禁用分类在任何代码路径都会从 Tab 列表消失。
  const activeCategories = remoteCategories
    .filter((category) => category && category.enabled !== false)
    .slice()
    .sort((a, b) => {
      const sa = Number.isFinite(Number(a.sort)) ? Number(a.sort) : 0;
      const sb = Number.isFinite(Number(b.sort)) ? Number(b.sort) : 0;
      return sa - sb;
    });
  const groups = activeCategories
    .map((category) => {
      const cityIds = new Set(getCities(data).map((city) => city.id));
      const tiles = destinations
        .filter((item) => item.type === category.key)
        .map((item) => {
          // 新接口优先使用显式 cityId；兼容旧数据时仅接受“目的地 id 与城市 id 完全一致”，不按名称或数组位置猜测。
          const candidateCityId = item.cityId || (cityIds.has(item.id) ? item.id : '');
          const cityId = cityIds.has(candidateCityId) ? candidateCityId : '';
          const badgeKind = item.featured === true ? 'featured' : item.hiddenGem === true ? 'hiddenGem' : '';
          return cityId ? {
            id: item.id,
            cityId,
            attractionId: item.attractionId || '',
            attractionIds: item.attractionIds || (item.attractionId ? [item.attractionId] : []),
            name: item.name,
            en: item.en,
            img: item.img,
            // sort 必须透传到 tile，否则下方排序比较器读到 undefined，全部落入 return 0 导致顺序错误。
            sort: item.sort === null || item.sort === undefined ? null : item.sort,
            featured: item.featured === true,
            hiddenGem: item.hiddenGem === true && item.featured !== true,
            badge: badgeKind ? { ...badges[badgeKind] } : null
          } : null;
        })
        .filter(Boolean)
        // 后台 sort（小在前）优先；未配置的保持原顺序（录入顺序）排在已配置之后。
        .sort((a, b) => {
          const sa = a.sort === undefined ? null : a.sort;
          const sb = b.sort === undefined ? null : b.sort;
          if (sa !== null && sb !== null && sa !== sb) return sa - sb;
          if (sa !== null) return -1;
          if (sb !== null) return 1;
          return 0;
        });
      const tab = locale === 'en'
        ? (category.nameEn || labels[category.key] || category.name || category.key)
        : locale === 'zh-TW'
          ? (category.nameTw || labels[category.key] || category.name || category.key)
          : (category.name || labels[category.key] || category.nameTw || category.key);
      return { key: category.key, tab, tiles, chips: [] };
    })
    .filter(Boolean);
  // Unknown destination types (those without a matching category.key) remain hidden
  // rather than being misclassified into the first tab.
  return groups;
}

module.exports = {
  loadContent,
  getCities,
  getAttractionsByCity,
  getAttractionsByIds,
  getAttractions,
  getDestinationByCity,
  getAttraction,
  getAudioAlbums,
  getGuideVideos,
  getHumanitiesFilms,
  getHumanitiesAlbums,
  getGuideVideoAlbum,
  getShareCard,
  localizeShareCard,
  getAttractionNames,
  getReferenceList,
  getHomeDestinations,
  getMiniProgramServiceEntries,
  getVehicleService,
  getCountries,
  getGuides,
  getGuide,
  getSelectedCountryId,
  setSelectedCountryId,
  countryName,
  fetchContent,
  invalidate,
  getLoadState: () => loadState
};

// 让缓存失效：后台修改内容后，下次 loadContent 会重新拉取而非使用内存缓存。
function invalidate() {
  cache = null;
  remoteLoaded = false;
  loadState = { source: 'local', status: 'initial', reason: '' };
}
