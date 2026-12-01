import { defineComponent, shallowRef } from 'vue'
import { isNavigationFailure, NavigationFailureType } from 'vue-router'
import { mapActions, mapMutations } from 'vuex'
import shaka from 'shaka-player'
import { Utils, YTNodes } from 'youtubei.js'
import FtLoader from '../../components/FtLoader/FtLoader.vue'
import FtShakaVideoPlayer from '../../components/FtShakaVideoPlayer/FtShakaVideoPlayer.vue'
import FtNativeMacVideoPlayer from '../../components/FtNativeMacVideoPlayer/FtNativeMacVideoPlayer.vue'
import FtNativeMacEmbedPlayer from '../../components/FtNativeMacEmbedPlayer/FtNativeMacEmbedPlayer.vue'
import WatchVideoInfo from '../../components/WatchVideoInfo/WatchVideoInfo.vue'
import WatchVideoChapters from '../../components/WatchVideoChapters/WatchVideoChapters.vue'
import WatchVideoDescription from '../../components/WatchVideoDescription/WatchVideoDescription.vue'
import CommentSection from '../../components/CommentSection/CommentSection.vue'
import WatchVideoLiveChat from '../../components/WatchVideoLiveChat/WatchVideoLiveChat.vue'
import WatchVideoPlaylist from '../../components/WatchVideoPlaylist/WatchVideoPlaylist.vue'
import WatchVideoRecommendations from '../../components/WatchVideoRecommendations/WatchVideoRecommendations.vue'
import FtAgeRestricted from '../../components/FtAgeRestricted/FtAgeRestricted.vue'
import { calculateColorLuminance } from '../../helpers/colors'
import {
  buildChaptersVttFile,
  buildVTTFileLocally,
  copyToClipboard,
  extractNumberFromString,
  formatDurationAsTimestamp,
  formatNumber,
  formatSubscriberCount,
  throttle,
  getLocalesWithFallback,
  showToast
} from '../../helpers/utils'
import {
  getLocalVideoInfo,
  mapLocalLegacyFormat,
  parseLocalSubscriberCount,
  parseLocalTextRuns,
  parseLocalWatchNextVideo
} from '../../helpers/api/local'
import {
  convertInvidiousToLocalFormat,
  generateInvidiousDashManifestLocally,
  getProxyUrl,
  invidiousGetVideoInformation,
  mapInvidiousLegacyFormat,
  youtubeImageUrlToInvidious
} from '../../helpers/api/invidious'
import { sortCaptions } from '../../helpers/player/utils'
import { MANIFEST_TYPE_SABR } from '../../helpers/player/SabrManifestParser'
import { withPlaybackTimeout } from '../../helpers/player/smartPlayback.cjs'
import { isDirectDashFormat, hasDirectDashPair } from '../../helpers/player/directDashRecovery.cjs'
import { isGoogleVideoDirect } from '../../helpers/player/directClientSelection.cjs'
import { useI18n } from 'vue-i18n'

/**
 * @typedef {{
 *   url: string,
 *   poToken: string,
 *   ustreamerConfig: string,
 *   clientInfo: {
 *     clientName: number,
 *     clientVersion: string,
 *     osName: string,
 *     osVersion: string
 *   }
 * }} SabrData
 */

const MANIFEST_TYPE_DASH = 'application/dash+xml'
const MANIFEST_TYPE_HLS = 'application/x-mpegurl'
const UNAVAILABLE_VIDEO_THUMBNAILS = {
  light: 'https://www.youtube.com/img/desktop/unavailable/unavailable_video.png',
  dark: 'https://www.youtube.com/img/desktop/unavailable/unavailable_video_dark_theme.png'
}

export default defineComponent({
  name: 'Watch',
  components: {
    'ft-loader': FtLoader,
    'ft-shaka-video-player': FtShakaVideoPlayer,
    'ft-native-mac-video-player': FtNativeMacVideoPlayer,
    'ft-native-mac-embed-player': FtNativeMacEmbedPlayer,
    'watch-video-info': WatchVideoInfo,
    'watch-video-chapters': WatchVideoChapters,
    'watch-video-description': WatchVideoDescription,
    CommentSection,
    'watch-video-live-chat': WatchVideoLiveChat,
    'watch-video-playlist': WatchVideoPlaylist,
    'watch-video-recommendations': WatchVideoRecommendations,
    'ft-age-restricted': FtAgeRestricted
  },
  beforeRouteLeave: async function (to, from, next) {
    this.watchLoadGeneration++
    this.widgetControlsActive = false
    this.stopLocalWidgetControls?.()
    if (process.env.IS_ELECTRON) window.ftElectron.updateLocalPlayerState(null)
    this.handleRouteChange()
    window.removeEventListener('beforeunload', this.handleWatchProgressAutoSave)
    document.removeEventListener('keydown', this.resetAutoplayInterruptionTimeout)
    document.removeEventListener('click', this.resetAutoplayInterruptionTimeout)

    if (this.$refs.player) {
      await this.destroyPlayer()
    }

    next()
  },
  setup: function () {
    const { t, locale } = useI18n()

    const liveChat = shallowRef(null)
    const accountWatchTracker = shallowRef(null)

    return { t, currentLocale: locale, liveChat, accountWatchTracker }
  },
  data: function () {
    return {
      startNextVideoInFullscreen: false,
      startNextVideoInFullwindow: false,
      startNextVideoInPip: false,
      isLoading: true,
      nativePlaybackExperimental: false,
      nativeEmbedExperimental: false,
      nativeMetadataReady: false,
      watchLoadGeneration: 0,
      watchLoadingMessage: '',
      watchRecoveryReason: '',
      pendingRouteReload: false,
      firstLoad: true,
      useTheatreMode: false,
      videoPlayerLoaded: false,
      musicPlaying: false,
      musicShuffle: false,
      musicCurrentTime: 0,
      musicShowDetails: false,
      stopLocalWidgetControls: null,
      widgetControlsActive: false,
      isFamilyFriendly: false,
      isLive: false,
      isLiveContent: false,
      isUpcoming: false,
      isPostLiveDvr: false,
      isUnlisted: false,
      upcomingTimestamp: null,
      upcomingTimeLeft: null,
      /** @type {'dash' | 'audio' | 'legacy'} */
      activeFormat: 'legacy',
      thumbnail: '',
      videoId: '',
      videoTitle: '',
      videoDescription: '',
      videoDescriptionHtml: '',
      license: '',
      videoViewCount: 0,
      videoLikeCount: 0,
      videoDislikeCount: 0,
      videoLengthSeconds: 0,
      videoChapters: [],
      videoCurrentChapterIndex: 0,
      /** @type {'chapters' | 'keyMoments'} */
      videoChaptersKind: 'chapters',
      channelName: '',
      channelThumbnail: '',
      channelId: '',
      channelSubscriptionCountText: '',
      videoPublished: 0,
      premiereDate: undefined,
      videoStoryboardSrc: '',
      /** @type {string|null} */
      manifestSrc: null,
      /** @type {(MANIFEST_TYPE_DASH|MANIFEST_TYPE_HLS|MANIFEST_TYPE_SABR)} */
      manifestMimeType: MANIFEST_TYPE_DASH,
      /** @type {SabrData | null} */
      sabrData: null,
      legacyFormats: [],
      captions: [],
      /** @type {import('youtubei.js').Misc.Format[]} */
      hlsAudioMetadata: [],
      /** @type {'EQUIRECTANGULAR' | 'EQUIRECTANGULAR_THREED_TOP_BOTTOM' | 'MESH'| null} */
      vrProjection: null,
      autoplayNextRecommendedVideo: false,
      autoplayNextPlaylistVideo: false,
      recommendedVideos: [],
      watchingPlaylist: false,
      playlistId: '',
      playlistType: '',
      playlistItemId: null,
      /** @type {number|null} */
      timestamp: null,
      // This should never be saved into history
      /** @type {number|null} */
      oneTimeTimestamp: null,
      playNextTimeout: null,
      playNextCountDownIntervalId: null,
      blockVideoAutoplay: false,
      autoplayInterruptionTimeout: null,
      playabilityStatus: '',
      totalAdTimeSeconds: 0,
      adEndTimeUnixMs: 0,

      onMountedRun: false,

      // error handling/messages
      /** @type {string|null} */
      errorMessage: null,
      /** @type {string[]|null} */
      customErrorIcon: null,
      videoGenreIsMusic: false,
      contentDisclosures: null,
      /** @type {Date|null} */
      streamingDataExpiryDate: null,
      currentPlaybackRate: null,

      isReloadingView: false,
      selectedPlayer: 'web',
      smartDirect: false,
      smartNextStage: 0,
      sabrRecoveryVideoId: null,
      sabrRecoveryAttempts: 0,
      sabrRecoveryPosition: 0,
      sabrRecoveryPending: false,
      sabrRecoveryDeferred: false,
      sabrRecoveryDeferredStage: 0,
      sabrRecoveryDeferredReason: '',
      pendingMediaRecovery: null,
      sabrPlaybackEnabled: true,
      sabrResumeVideoId: null,
    }
  },
  computed: {
    historyEntry: function () {
      return this.$store.getters.getHistoryCacheById[this.videoId]
    },
    historyEntryExists: function () {
      return typeof this.historyEntry !== 'undefined'
    },
    rememberHistory: function () {
      return this.$store.getters.getRememberHistory
    },
    watchedProgressSavingEnabled: function () {
      return this.$store.getters.getWatchedProgressSavingMode !== 'never'
    },
    autosaveWatchedProgress: function () {
      return this.$store.getters.getWatchedProgressSavingMode === 'auto'
    },
    saveVideoHistoryWithLastViewedPlaylist: function () {
      return this.$store.getters.getSaveVideoHistoryWithLastViewedPlaylist
    },
    backendPreference: function () {
      return this.$store.getters.getBackendPreference
    },
    backendFallback: function () {
      return this.$store.getters.getBackendFallback
    },
    currentInvidiousInstanceUrl: function () {
      return this.$store.getters.getCurrentInvidiousInstanceUrl
    },
    proxyVideos: function () {
      return this.$store.getters.getProxyVideos
    },
    defaultAutoplayInterruptionIntervalHours: function () {
      return this.$store.getters.getDefaultAutoplayInterruptionIntervalHours
    },
    defaultInterval: function () {
      return this.$store.getters.getDefaultInterval
    },
    defaultViewingMode: function () {
      return this.$store.getters.getDefaultViewingMode
    },
    enableSabr: function () { return this.$store.getters.getEnableSabr },
    defaultVideoFormat: function () {
      return this.$store.getters.getDefaultVideoFormat
    },
    autoplayEnabled: function () {
      return this.watchingPlaylist ? this.autoplayNextPlaylistVideo : this.autoplayNextRecommendedVideo
    },
    thumbnailPreference: function () {
      return this.$store.getters.getThumbnailPreference
    },
    autoplayNextRecommendedVideoByDefault: function () {
      return this.$store.getters.getPlayNextVideo
    },
    autoplayNextPlaylistVideoByDefault: function () {
      return this.$store.getters.getAutoplayPlaylists
    },
    hideRecommendedVideos: function () {
      return this.$store.getters.getHideRecommendedVideos
    },
    hideLiveChat: function () {
      return this.$store.getters.getHideLiveChat
    },
    hideComments: function () {
      return this.$store.getters.getHideComments
    },
    hideVideoDescription: function () {
      return this.$store.getters.getHideVideoDescription
    },
    showFamilyFriendlyOnly: function () {
      return this.$store.getters.getShowFamilyFriendlyOnly
    },
    hideChannelSubscriptions: function () {
      return this.$store.getters.getHideChannelSubscriptions
    },
    hideVideoLikesAndDislikes: function () {
      return this.$store.getters.getHideVideoLikesAndDislikes
    },
    theatrePossible: function () {
      return !this.hideRecommendedVideos || (!this.hideLiveChat && this.isLive) || this.watchingPlaylist
    },
    autoplayPossible: function () {
      return (!this.watchingPlaylist && !this.hideRecommendedVideos && !!this.nextRecommendedVideo) ||
      (this.watchingPlaylist && !this.$refs.watchVideoPlaylist?.shouldStopDueToPlaylistEnd)
    },
    hideChapters: function () {
      return this.$store.getters.getHideChapters
    },
    channelsHiddenIdSet() {
      return this.$store.getters.getChannelsHiddenIdSet
    },
    forbiddenTitles() {
      return JSON.parse(this.$store.getters.getForbiddenTitles.toLowerCase())
    },
    isUserPlaylistRequested: function () {
      return this.$route.query.playlistType === 'user'
    },
    userPlaylistsReady: function () {
      return this.$store.getters.getPlaylistsReady
    },
    selectedUserPlaylist: function () {
      if (this.playlistId == null || this.playlistId === '') { return null }
      if (!this.isUserPlaylistRequested) { return null }

      return this.$store.getters.getPlaylist(this.playlistId)
    },
    nextRecommendedVideo: function () {
      return this.recommendedVideos.find((video) =>
        !this.isHiddenVideo(this.forbiddenTitles, this.channelsHiddenIdSet, video)
      )
    },
    startTimeSeconds: function () {
      if (this.isLoading || this.isLive) {
        return null
      }

      if (this.oneTimeTimestamp !== null && this.oneTimeTimestamp < this.videoLengthSeconds) {
        return this.oneTimeTimestamp
      } else if (this.timestamp !== null && this.timestamp < this.videoLengthSeconds) {
        return this.timestamp
      } else if (this.watchedProgressSavingEnabled && this.historyEntryExists) {
        // For UX consistency, no progress reading if writing disabled

        /** @type {number} */
        const watchProgress = this.historyEntry.watchProgress

        if (watchProgress > 0 && watchProgress < this.videoLengthSeconds - 2) {
          return watchProgress
        }
      }

      return null
    },

    canSaveWatchProgress() {
      if (this.isUpcoming || this.isLive) { return false }

      // `this.$refs.player?.hasLoaded` cannot be used in computed property
      return !this.isLoading
    },

    chaptersSrc() {
      if (this.videoChapters.length > 0) {
        const vttText = buildChaptersVttFile(this.videoChapters)

        return `data:text/vtt,${encodeURIComponent(vttText)}`
      } else {
        return ''
      }
    }
  },
  watch: {
    videoTitle() { this.syncLocalPlayerState() },
    channelName() { this.syncLocalPlayerState() },
    videoPlayerLoaded() { this.syncLocalPlayerState() },
    isLoading() { this.syncLocalPlayerState() },
    errorMessage() { this.syncLocalPlayerState() },
    musicPlaying(playing) {
      this.syncLocalPlayerState()
      if (playing && this.sabrResumeVideoId === this.videoId) this.sabrResumeVideoId = null
      if (playing && this.sabrRecoveryDeferred && this.$route.params.id === this.videoId) this.onSabrReloadRequested(this.sabrRecoveryDeferredStage, this.sabrRecoveryDeferredReason)
    },
    musicShuffle() { this.syncLocalPlayerState() },
    watchingPlaylist(value) {
      if (!value) this.musicShuffle = false
      this.syncLocalPlayerState()
    },
    async $route() {
      if (this.$route.params.id !== this.videoId) {
        this.sabrRecoveryDeferred = false
        this.pendingMediaRecovery = null
        this.sabrResumeVideoId = null
        this.watchRecoveryReason = ''
      }
      this.syncLocalPlayerState()
      if (this.isReloadingView) {
        this.watchLoadGeneration++
        this.pendingRouteReload = true
        return
      }
      await this.reloadView()
    },
    userPlaylistsReady() {
      this.onMountedDependOnLocalStateLoading()
    },
  },
  created: function () {
    this.videoId = this.$route.params.id
    this.activeFormat = this.defaultVideoFormat
    // So that the value for this session remains unchanged even if setting changed
    this.autoplayNextRecommendedVideo = this.autoplayNextRecommendedVideoByDefault
    this.autoplayNextPlaylistVideo = this.autoplayNextPlaylistVideoByDefault

    this.checkIfTimestamp()
    this.currentPlaybackRate = this.$store.getters.getDefaultPlayback
  },
  mounted: function () {
    if (process.env.IS_ELECTRON) {
      this.widgetControlsActive = true
      this.stopLocalWidgetControls = window.ftElectron.onLocalPlayerCommand(this.handleLocalPlayerCommand)
      this.syncLocalPlayerState()
    }
    this.onMountedDependOnLocalStateLoading()
  },
  methods: {
    syncLocalPlayerState() {
      if (!process.env.IS_ELECTRON || !this.widgetControlsActive) return
      const loaded = this.$route.query.music === '1' && this.videoPlayerLoaded && !this.isLoading && !this.errorMessage && this.videoTitle
      window.ftElectron.updateLocalPlayerState(loaded
        ? {
            title: this.videoTitle,
            artist: this.channelName,
            playing: this.musicPlaying,
            shuffle: this.watchingPlaylist && this.musicShuffle,
          }
        : null)
    },
    handleLocalPlayerCommand(command) {
      if (this.$route.query.music !== '1' || !this.videoPlayerLoaded || this.isLoading || this.errorMessage) return
      switch (command) {
        case 'toggle': this.toggleMusicPlayback(); break
        case 'next': this.handleSkipToNext(); break
        case 'prev': this.handleSkipToPrev(); break
        case 'shuffle': this.toggleMusicShuffle(); break
      }
    },
    toggleMusicPlayback() { this.$refs.player?.togglePlayback() },
    toggleMusicShuffle() { this.$refs.watchVideoPlaylist?.toggleShuffle() },
    toggleMusicCaptions() {
      if (!this.$refs.player?.toggleCaptions()) showToast(this.t('Music.No captions'))
    },
    seekMusic(event) {
      const seconds = Number(event.target.value)
      if (Number.isFinite(seconds)) this.$refs.player?.setCurrentTime(seconds)
    },
    musicTime(seconds) { return formatDurationAsTimestamp(Math.max(0, Math.floor(seconds || 0))) },
    async reloadView(playerFallbackStage = 0, recoveryTimestamp = null) {
      if (this.isReloadingView) { return }

      try {
        this.isReloadingView = true

        await this.handleRouteChange()

        if (this.$refs.player) {
          await this.destroyPlayer()
        }

        // react to route changes...
        this.videoId = this.$route.params.id
        this.resetVideoState()

        this.firstLoad = true
        this.videoPlayerLoaded = false
        this.activeFormat = this.defaultVideoFormat

        this.checkIfTimestamp()
        if (Number.isFinite(recoveryTimestamp)) this.oneTimeTimestamp = recoveryTimestamp
        this.checkIfPlaylist()
        this.setViewingModeOnRouteChange()

        await this.loadVideoInformation(playerFallbackStage, recoveryTimestamp !== null)
      } finally {
        this.isReloadingView = false
        if (this.pendingRouteReload) {
          this.pendingRouteReload = false
          await this.reloadView()
        }
        this.flushPendingMediaRecovery()
      }
    },

    resetVideoState: function () {
      this.watchLoadGeneration++
      this.watchLoadingMessage = ''
      this.accountWatchTracker = null
      this.musicPlaying = false
      this.musicCurrentTime = 0
      this.selectedPlayer = 'web'
      this.smartDirect = false
      this.smartNextStage = 0
      this.isLoading = true
      this.nativePlaybackExperimental = false
      this.nativeEmbedExperimental = false
      this.nativeMetadataReady = false
      this.isFamilyFriendly = false
      this.isLive = false
      this.liveChat = null
      this.isLiveContent = false
      this.isUpcoming = false
      this.isPostLiveDvr = false
      this.isUnlisted = false
      this.upcomingTimestamp = null
      this.upcomingTimeLeft = null
      this.thumbnail = ''
      this.videoTitle = ''
      this.videoDescription = ''
      this.videoDescriptionHtml = ''
      this.license = ''
      this.contentDisclosures = null
      this.videoViewCount = 0
      this.videoLikeCount = 0
      this.videoDislikeCount = 0
      this.videoLengthSeconds = 0
      this.videoChapters = []
      this.videoCurrentChapterIndex = 0
      this.videoChaptersKind = 'chapters'
      this.channelName = ''
      this.channelThumbnail = ''
      this.channelId = ''
      this.channelSubscriptionCountText = ''
      this.videoPublished = 0
      this.premiereDate = undefined
      this.videoStoryboardSrc = ''
      this.manifestSrc = null
      this.manifestMimeType = MANIFEST_TYPE_DASH
      this.sabrData = null
      this.legacyFormats = []
      this.captions = []
      this.vrProjection = null
      this.recommendedVideos = []
      this.playabilityStatus = ''
      this.adEndTimeUnixMs = 0
      this.errorMessage = null
      this.customErrorIcon = null
      this.videoGenreIsMusic = false
      this.streamingDataExpiryDate = null
      this.updateTitle()
    },

    onMountedDependOnLocalStateLoading() {
      // Prevent running twice
      if (this.onMountedRun) { return }
      // Stuff that require user playlists to be ready
      if (this.isUserPlaylistRequested && !this.userPlaylistsReady) { return }

      this.onMountedRun = true

      this.checkIfPlaylist()

      // this has to be below checkIfPlaylist() as theatrePossible needs to know if there is a playlist or not
      this.setViewingModeOnFirstLoad()

      this.loadVideoInformation()

      document.removeEventListener('keydown', this.resetAutoplayInterruptionTimeout)
      document.removeEventListener('click', this.resetAutoplayInterruptionTimeout)
      document.addEventListener('keydown', this.resetAutoplayInterruptionTimeout)
      document.addEventListener('click', this.resetAutoplayInterruptionTimeout)

      window.addEventListener('beforeunload', this.handleWatchProgressAutoSave)
      this.resetAutoplayInterruptionTimeout()
    },

    async loadVideoInformation(playerFallbackStage = 0, tryDirectRecovery = false) {
      const requestedVideoId = this.videoId
      const generation = ++this.watchLoadGeneration
      let nativeMode = 'off'
      if (process.env.IS_ELECTRON) {
        try { nativeMode = await window.ftElectron.getNativePlayerMode() } catch { nativeMode = 'unavailable' }
        if (!['off', 'available', 'embed', 'unavailable', 'embed-addon-missing', 'embed-addon-load', 'embed-runtime'].includes(nativeMode)) nativeMode = 'unavailable'
      }
      if (generation !== this.watchLoadGeneration || requestedVideoId !== this.videoId || this.$route.params.id !== requestedVideoId) return
      if (nativeMode !== 'off') {
        // Opt-in means exactly one source, no automatic fallback to the
        // existing source checker or a different backend.
        this.nativePlaybackExperimental = nativeMode === 'available' || nativeMode === 'embed'
        this.nativeEmbedExperimental = nativeMode === 'embed'
        this.thumbnail = `https://i.ytimg.com/vi/${requestedVideoId}/hqdefault.jpg`
        this.playabilityStatus = 'OK'
        this.isLoading = false
        if (!this.nativePlaybackExperimental) {
          const suffix = nativeMode.startsWith('embed-') ? ` (${nativeMode})` : ''
          this.errorMessage = this.t('Video.Native experiment unavailable') + suffix
        }
        this.updateTitle()
        return
      }
      if (!process.env.SUPPORTS_LOCAL_API || this.backendPreference === 'invidious') {
        this.getVideoInformationInvidious()
      } else {
        await this.getVideoInformationLocal(playerFallbackStage, tryDirectRecovery)
      }
    },

    onNativeMetadata(metadata) {
      if (!metadata || !this.nativePlaybackExperimental) return
      this.videoTitle = metadata.title || this.videoId
      this.channelName = metadata.author || ''
      this.channelId = metadata.channelId || ''
      this.videoLengthSeconds = metadata.duration || 0
      this.isLive = metadata.live === true
      this.isLiveContent = metadata.live === true
      this.isFamilyFriendly = metadata.familySafe === true
      this.nativeMetadataReady = true
      this.updateTitle()
    },

    onNativePlayerError(code) {
      if (!this.nativePlaybackExperimental) return
      // Only fixed categories may reach the UI, never an upstream message or URL.
      const safeCodes = [
        'attach-failed', 'resolver-failed', 'request-failed', 'timeout', 'invalid-response',
        'response-too-large', 'playability-not-ok', 'video-mismatch', 'hls-missing',
        'hls-untrusted', 'load-failed', 'snapshot-failed', 'item-failed', 'ready-timeout',
        'embed-component', 'embed-start', 'embed-start-invalid', 'embed-start-denied', 'embed-start-busy', 'embed-start-cancelled',
        'embed-wrapper-create', 'embed-wrapper-open', 'embed-wrapper-timeout', 'embed-wrapper-invalid',
        'embed-attach', 'embed-geometry', 'embed-source', 'embed-snapshot', 'embed-webkit-failed', 'embed-load-timeout'
      ]
      const suffix = safeCodes.includes(code) ? ` (${code})` : ''
      this.errorMessage = this.t('Video.Native experiment unavailable') + suffix
      this.videoPlayerLoaded = false
      this.musicPlaying = false
    },

    setViewingModeOnFirstLoad: function () {
      switch (this.defaultViewingMode) {
        case 'theatre':
          this.useTheatreMode = this.theatrePossible
          break
        case 'fullscreen':
        case 'fullscreen_always_on':
          this.startNextVideoInFullscreen = true
          break
        case 'fullwindow':
        case 'fullwindow_always_on':
          this.startNextVideoInFullwindow = true
          break
        case 'pip':
          this.startNextVideoInPip = true
      }
    },

    setViewingModeOnRouteChange: function () {
      switch (this.defaultViewingMode) {
        case 'fullscreen_always_on':
          this.startNextVideoInFullscreen = true
          break
        case 'fullwindow_always_on':
          this.startNextVideoInFullwindow = true
          break
      }
    },

    changeTimestamp: function (timestamp) {
      const player = this.$refs.player

      if (!this.isLoading && player?.hasLoaded) {
        player.setCurrentTime(timestamp)
      }
    },

    getVideoInformationLocal: async function (playerFallbackStage = 0, tryDirectRecovery = false) {
      if (this.firstLoad) {
        this.isLoading = true
      }

      const requestedVideoId = this.videoId
      const generation = ++this.watchLoadGeneration
      const isCurrent = () => this.watchLoadGeneration === generation && this.videoId === requestedVideoId && this.$route.params.id === requestedVideoId
      const onProgress = stage => {
        // Fixed local strings only: never show player URLs or proof tokens.
        const labels = {
          player: () => this.t('Video.Loading player script'),
          tv: () => this.t('Video.Loading TV source'),
          visionos: () => this.t('Video.Loading visionOS source'),
          ios: () => this.t('Video.Loading iOS source'),
          'android-vr': () => this.t('Video.Loading VR source'),
          details: () => this.t('Video.Loading video details'),
          formats: () => this.t('Video.Loading formats'),
          web: () => this.t('Video.Loading web fallback'),
          'web-account': () => this.t('Video.Loading account session'),
          'web-page': () => this.t('Video.Loading web page'),
          'web-script': () => this.t('Video.Loading web script'),
          'web-proof': () => this.t('Video.Loading web proof'),
          'web-response': () => this.t('Video.Loading web response'),
          'web-alternative': () => this.t('Video.Loading alternative source'),
          'web-details': () => this.t('Video.Loading video details'),
          'web-formats': () => this.t('Video.Loading formats'),
          manifest: () => this.t('Video.Loading manifest'),
        }
        if (Object.hasOwn(labels, stage) && isCurrent() && this.isLoading) {
          const prefix = this.watchRecoveryReason === '403' ? `${this.t('Video.Recovering media rejection')} ` : ''
          this.watchLoadingMessage = prefix + labels[stage]()
        }
      }
      onProgress('player')
      try {
        // Settings changes apply on the next video/player reload, not mid-stream.
        const videoInfo = await withPlaybackTimeout(
          () => getLocalVideoInfo(requestedVideoId, { playerFallbackStage, enableSabr: this.enableSabr, smartPlayback: true, onProgress }),
          180000
        )
        if (!isCurrent()) return
        const enableSabr = videoInfo.smartDirect ? false : this.enableSabr
        this.smartDirect = !!videoInfo.smartDirect
        this.smartNextStage = videoInfo.smartNextStage ?? 0
        this.sabrPlaybackEnabled = enableSabr
        const { info: result, poToken, clientInfo, adEndTimeUnixMs, contentDisclosures, watchTracker } = videoInfo
        this.accountWatchTracker = watchTracker ?? null
        this.selectedPlayer = videoInfo.selectedPlayer ?? 'web'
        this.contentDisclosures = contentDisclosures || null

        const playabilityStatus = result.playability_status
        this.playabilityStatus = playabilityStatus.status

        if (playabilityStatus.status === 'LOGIN_REQUIRED' &&
            (playabilityStatus.error_screen?.reason?.text === 'Private video' || playabilityStatus.reason === 'Private video')) {
          // Private videos cannot be played in FreeTube, as they require to be logged as the owner of the video
          // so there is no point continuing or trying any other backends as it will always fail
          this.errorMessage = this.t('Video.Private')
          this.thumbnail = this.getUnavailableVideoThumbnail()
          this.isLoading = false
          this.updateTitle()
          return
        }

        this.adEndTimeUnixMs = adEndTimeUnixMs

        this.isFamilyFriendly = result.basic_info.is_family_safe

        this.recommendedVideos = result.watch_next_feed
          ?.filter((item) => {
            return item.type === 'CompactVideo' || item.type === 'CompactMovie' ||
              (item.type === 'LockupView' && (item.content_type === 'VIDEO' || item.content_type === 'STATION'))
          })
          .map(parseLocalWatchNextVideo).filter(_ => _)
          // place watched recommended videos last
          .sort(this.sortWatchedVideosLast) ?? []

        if (this.showFamilyFriendlyOnly && !this.isFamilyFriendly) {
          this.isLoading = false
          this.handleVideoEnded()
          return
        }

        // extract localised title first and fall back to the not localised one
        this.videoTitle = result.primary_info?.title.text?.trim() ?? result.basic_info.title?.trim()
        this.videoViewCount = result.basic_info.view_count ?? (result.primary_info.view_count ? extractNumberFromString(result.primary_info.view_count.text) : null)
        this.license = result.secondary_info.metadata.rows.find(element => element.title?.text === 'License')?.contents[0]?.text

        this.channelId = result.basic_info.channel_id ?? result.secondary_info.owner?.author.id
        this.channelName = result.basic_info.author ?? result.secondary_info.owner?.author.name

        if (result.secondary_info.owner?.author) {
          this.channelThumbnail = result.secondary_info.owner.author.best_thumbnail?.url ?? ''
        } else {
          this.channelThumbnail = ''
        }

        this.videoGenreIsMusic = result.basic_info.category === 'Music'

        this.updateSubscriptionDetails({
          channelThumbnailUrl: this.channelThumbnail.length === 0 ? null : this.channelThumbnail,
          channelName: this.channelName,
          channelId: this.channelId
        })

        if (result.page[0].microformat?.publish_date) {
          // `result.page[0].microformat.publish_date` example value: `2023-08-12T08:59:59-07:00`
          this.videoPublished = Date.parse(result.page[0].microformat.publish_date)
        } else {
          // text date Jan 1, 2000, not as accurate but better than nothing
          this.videoPublished = Date.parse(result.primary_info.published)
        }

        if (result.secondary_info?.description.runs) {
          try {
            this.videoDescription = parseLocalTextRuns(result.secondary_info.description.runs)
          } catch (error) {
            console.error('Failed to extract the localised description, falling back to the standard one.', error, JSON.stringify(result.secondary_info.description.runs))
            this.videoDescription = result.basic_info.short_description
          }
        } else {
          this.videoDescription = result.basic_info.short_description
        }

        switch (this.thumbnailPreference) {
          case 'start':
            this.thumbnail = `https://i.ytimg.com/vi/${this.videoId}/maxres1.jpg`
            break
          case 'middle':
            this.thumbnail = `https://i.ytimg.com/vi/${this.videoId}/maxres2.jpg`
            break
          case 'end':
            this.thumbnail = `https://i.ytimg.com/vi/${this.videoId}/maxres3.jpg`
            break
          default:
            this.thumbnail = result.basic_info.thumbnail?.[0].url ?? `https://i.ytimg.com/vi/${this.videoId}/maxresdefault.jpg`
            break
        }

        if (this.hideVideoLikesAndDislikes) {
          this.videoLikeCount = null
          this.videoDislikeCount = null
        } else {
          this.videoLikeCount = isNaN(result.basic_info.like_count) ? 0 : result.basic_info.like_count

          // YouTube doesn't return dislikes anymore
          this.videoDislikeCount = 0
        }

        this.isLive = !!result.basic_info.is_live
        this.isUpcoming = !!result.basic_info.is_upcoming
        this.isLiveContent = !!result.basic_info.is_live_content
        this.isPostLiveDvr = !!result.basic_info.is_post_live_dvr
        this.isUnlisted = !!result.basic_info.is_unlisted

        const subCount = !result.secondary_info.owner.subscriber_count.isEmpty() ? parseLocalSubscriberCount(result.secondary_info.owner.subscriber_count.text) : NaN

        if (!isNaN(subCount)) {
          this.channelSubscriptionCountText = subCount >= 10000 ? formatNumber(subCount, { notation: 'compact' }) : formatSubscriberCount(subCount)
        } else {
          this.channelSubscriptionCountText = ''
        }

        let chapters = []
        let chaptersKind = 'chapters'
        if (!this.hideChapters) {
          const rawChapters = result.player_overlays?.decorated_player_bar?.player_bar?.markers_map
            ?.find(marker => marker.marker_key === 'DESCRIPTION_CHAPTERS')?.value.chapters

          if (rawChapters) {
            for (const chapter of rawChapters) {
              const start = chapter.time_range_start_millis / 1000

              chapters.push({
                title: chapter.title.text,
                timestamp: formatDurationAsTimestamp(start),
                startSeconds: start,
                endSeconds: 0,
                thumbnail: chapter.thumbnail[0]
              })
            }
          } else {
            /** @type {import('youtubei.js').YTNodes.MacroMarkersList | null | undefined} */
            const macroMarkersList = result.page[1]?.engagement_panels
              ?.find(pannel => pannel.panel_identifier === 'engagement-panel-macro-markers-auto-chapters')?.content

            if (macroMarkersList) {
              for (const item of macroMarkersList.contents) {
                if (item instanceof YTNodes.MacroMarkersListItem) {
                  chapters.push({
                    title: item.title.text,
                    timestamp: item.time_description.text,
                    startSeconds: Utils.timeToSeconds(item.time_description.text),
                    endSeconds: 0,
                    thumbnail: item.thumbnail[0]
                  })
                }
              }
              chaptersKind = 'keyMoments'
            } else {
              chapters = this.extractChaptersFromDescription(result.basic_info.short_description ?? result.secondary_info.description.text)
            }
          }

          if (chapters.length > 0) {
            this.addChaptersEndSeconds(chapters, result.basic_info.duration)

            // prevent vue from adding reactivity which isn't needed
            // as the chapter objects are read-only after this anyway
            // the chapters are checked for every timeupdate event that the player emits
            // this should lessen the performance and memory impact of the chapters
            chapters.forEach(Object.freeze)
          }
        }

        this.videoChapters = chapters
        this.videoChaptersKind = chaptersKind
        this.hlsAudioMetadata = []

        // The apostrophe is intentionally that one (char code 8217), because that is the one YouTube uses
        const BOT_MESSAGE = 'Sign in to confirm you’re not a bot'

        const isDrmProtected = result.streaming_data?.adaptive_formats.some(format => format.drm_families || format.drm_track_type)

        if (playabilityStatus.status === 'UNPLAYABLE' || playabilityStatus.status === 'LOGIN_REQUIRED' || isDrmProtected) {
          if (playabilityStatus.error_screen?.offer_id === 'sponsors_only_video') {
            // Members-only videos can only be watched while logged into a Google account that is a paid channel member
            // so there is no point trying any other backends as it will always fail
            this.errorMessage = this.t('Video.MembersOnly')
            this.customErrorIcon = ['fas', 'money-check-dollar']
            this.isLoading = false
            this.updateTitle()
            return
          } else if (playabilityStatus.reason === 'Sign in to confirm your age' || (result.has_trailer && result.getTrailerInfo() === null)) {
            // Age-restricted videos can only be watched while logged into a Google account that is age-verified
            // so there is no point trying any other backends as it will always fail
            this.errorMessage = this.t('Video.AgeRestricted')
            this.isLoading = false
            this.updateTitle()
            return
          } else if (isDrmProtected) {
            // DRM protected videos (e.g. movies) cannot be played in FreeTube,
            // as they require the proprietary and closed source Wideview CDM which is understandably not included in standard Electron builds
            this.errorMessage = this.t('Video.DRMProtected')
            this.isLoading = false
            this.updateTitle()
            return
          }

          let errorText

          if (playabilityStatus.reason === BOT_MESSAGE || playabilityStatus.reason === 'Please sign in') {
            errorText = this.t('Video.IP block')
          } else {
            errorText = `[${playabilityStatus.status}] ${playabilityStatus.reason}`

            const subreason = playabilityStatus.error_screen?.subreason?.text
            if (subreason) {
              errorText += `: ${subreason}`
            }
          }

          if (this.backendFallback) {
            throw new Error(errorText)
          } else {
            this.errorMessage = errorText
            this.isLoading = false
            this.updateTitle()
            return
          }
        }

        if (!this.hideLiveChat && (this.isLive || this.isUpcoming) && result.livechat) {
          this.liveChat = result.getLiveChat()
        } else {
          this.liveChat = null
        }

        if ((this.isLive || this.isPostLiveDvr) && !this.isUpcoming) {
          if (!enableSabr && !result.streaming_data?.dash_manifest_url && !result.streaming_data?.hls_manifest_url) {
            this.errorMessage = this.t('Video.Direct streaming unavailable')
            this.isLoading = false
            this.updateTitle()
            return
          }
          if (result.streaming_data.dash_manifest_url) {
            this.manifestSrc = result.streaming_data.dash_manifest_url
            this.manifestMimeType = MANIFEST_TYPE_DASH
          } else {
            this.manifestSrc = result.streaming_data.hls_manifest_url
            this.manifestMimeType = MANIFEST_TYPE_HLS

            this.hlsAudioMetadata = result.streaming_data.adaptive_formats
              .filter((format) => format.mime_type.startsWith('audio/mp4'))
          }

          this.streamingDataExpiryDate = result.streaming_data.expires

          if (this.activeFormat === 'legacy') {
            this.activeFormat = 'dash'
          }
        } else if (this.isUpcoming) {
          const upcomingTimestamp = result.basic_info.start_timestamp

          if (upcomingTimestamp) {
            const timestampOptions = {
              month: 'long',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit'
            }
            const now = new Date()
            if (now.getFullYear() < upcomingTimestamp.getFullYear()) {
              Object.defineProperty(timestampOptions, 'year', {
                value: 'numeric'
              })
            }
            const locales = getLocalesWithFallback(this.currentLocale)
            this.upcomingTimestamp = Intl.DateTimeFormat(locales, timestampOptions).format(upcomingTimestamp)

            let upcomingTimeLeft = upcomingTimestamp - now

            // Convert from ms to second to minute
            upcomingTimeLeft = (upcomingTimeLeft / 1000) / 60
            let timeUnit = 'minute'

            // Youtube switches to showing time left in minutes at 120 minutes remaining
            if (upcomingTimeLeft > 120) {
              upcomingTimeLeft /= 60
              timeUnit = 'hour'
            }

            if (timeUnit === 'hour' && upcomingTimeLeft > 24) {
              upcomingTimeLeft /= 24
              timeUnit = 'day'
            }

            // Value after decimal not to be displayed
            // e.g. > 2 days = display as `2 days`
            upcomingTimeLeft = Math.floor(upcomingTimeLeft)

            // Displays when less than a minute remains
            // Looks better than `Premieres in x seconds`
            if (upcomingTimeLeft < 1) {
              this.upcomingTimeLeft = this.t('Video.Published.In less than a minute').toLowerCase()
            } else {
              const locales = getLocalesWithFallback(this.currentLocale)
              // TODO a I18n entry for time format might be needed here
              this.upcomingTimeLeft = new Intl.RelativeTimeFormat(locales).format(upcomingTimeLeft, timeUnit)
            }

            this.premiereDate = upcomingTimestamp
          } else {
            this.upcomingTimestamp = null
            this.upcomingTimeLeft = null
            this.premiereDate = undefined
          }
        }

        if ((!this.isUpcoming && !this.isLive && !this.isPostLiveDvr) || (this.isUpcoming && this.playabilityStatus === 'OK')) {
          this.videoLengthSeconds = result.basic_info.duration
          if (result.streaming_data) {
            this.streamingDataExpiryDate = result.streaming_data.expires

            if (result.streaming_data.formats.length > 0) {
              const formats = enableSabr
                ? result.streaming_data.formats
                : result.streaming_data.formats.filter(format =>
                    format.has_audio && format.has_video && isGoogleVideoDirect({ url: format.freeTubeUrl }))
              this.legacyFormats = formats.map(mapLocalLegacyFormat)
            }

            if (result.captions) {
              const captionTracks = result.captions?.caption_tracks?.map((caption) => {
                const url = new URL(caption.base_url)
                url.searchParams.set('fmt', 'vtt')

                return {
                  id: caption.vss_id,
                  url: url.toString(),
                  label: caption.name.text,
                  language: caption.language_code,
                  mimeType: 'text/vtt'
                }
              }) ?? []

              if (captionTracks.length > 0) {
                const languagesSet = new Set([this.currentLocale, this.currentLocale.split('-')[0]])

                // special cases
                switch (this.currentLocale) {
                  case 'nn':
                  case 'nb-NO':
                    // according to https://en.wikipedia.org/wiki/List_of_ISO_639-1_codes
                    // "no" is the macro language for "nb" and "nn"
                    languagesSet.add('no')
                    break
                  case 'he':
                    // according to https://en.wikipedia.org/wiki/List_of_ISO_639-1_codes
                    // "iw" is the old/original code for Hewbrew, these days it's "he"
                    languagesSet.add('iw')
                    break
                }

                if (!captionTracks.some(captionTrack => languagesSet.has(captionTrack.language))) {
                  const translatedCaptionTrack = this.getTranslatedLocaleCaption(result.captions, languagesSet)

                  if (translatedCaptionTrack) {
                    captionTracks.push(translatedCaptionTrack)
                  }
                }
              }

              this.captions = sortCaptions(captionTracks)
            }
          } else {
            if (!enableSabr) {
              this.errorMessage = this.t('Video.Direct streaming unavailable')
              this.isLoading = false
              this.updateTitle()
              return
            }
            // Do not leave the full-page loader running when no formats were
            // returned, or silently skip a video while recovery is failing.
            this.errorMessage = this.t('Video.Playback formats unavailable')
            this.isLoading = false
            this.updateTitle()
            return
          }

          let storyboard

          if (result.storyboards?.type === 'PlayerStoryboardSpec') {
            /** @type {import('youtubei.js/dist/src/parser/classes/PlayerStoryboardSpec').StoryboardData[]} */
            let source = result.storyboards.boards
            if (window.innerWidth < 500) {
              source = source.filter((board) => board.thumbnail_height <= 90)
            }

            storyboard = source.at(-1)
            this.videoStoryboardSrc = this.createLocalStoryboardUrls(storyboard)
          }

          if (result.streaming_data?.adaptive_formats.length > 0) {
            this.vrProjection = result.streaming_data.adaptive_formats
              .find(format => {
                return format.has_video &&
                  typeof format.projection_type === 'string' &&
                  format.projection_type !== 'RECTANGULAR'
              })
              ?.projection_type ?? null

            let directManifest = null
            const directFormats = result.streaming_data.adaptive_formats.filter(format =>
              isGoogleVideoDirect({ url: format.url, signatureCipher: format.signature_cipher, cipher: format.cipher }))
            if ((!enableSabr || tryDirectRecovery) && hasDirectDashPair(directFormats)) {
              try {
                onProgress('manifest')
                directManifest = await this.createLocalDashManifest(result, false, true)
                if (!isCurrent()) return
              } catch {
                console.warn('SABR: direct DASH recovery was unavailable.')
              }
              if (!isCurrent()) return
            }
            if (directManifest) {
              if (enableSabr) console.warn('SABR: trying direct DASH recovery.')
              this.manifestSrc = directManifest
              this.manifestMimeType = MANIFEST_TYPE_DASH
            } else if (!enableSabr) {
              this.manifestSrc = null
              if (this.legacyFormats.length > 0) {
                this.activeFormat = 'legacy'
              } else {
                this.errorMessage = this.t('Video.Direct streaming unavailable')
                this.isLoading = false
                this.updateTitle()
                return
              }
            } else if (
              videoInfo.info.streaming_data?.server_abr_streaming_url &&
              videoInfo.info.player_config?.media_common_config?.media_ustreamer_request_config
            ) {
              const storyboards = storyboard
                ? [{
                    templateUrl: storyboard.template_url,
                    mimeType: 'image/webp',
                    columns: storyboard.columns,
                    rows: storyboard.rows,
                    thumbnailCount: storyboard.thumbnail_count,
                    thumbnailWidth: storyboard.thumbnail_width,
                    thumbnailHeight: storyboard.thumbnail_height,
                    storyboardCount: storyboard.storyboard_count,
                    interval: storyboard.interval > 0 ? storyboard.interval / 1000 : 0
                  }]
                : []

              this.manifestSrc = this.createLocalSabrManifest(result, poToken, clientInfo, storyboards)
              this.manifestMimeType = MANIFEST_TYPE_SABR
            } else if (
              result.streaming_data.adaptive_formats[0]?.url ||
              result.streaming_data.adaptive_formats[0]?.signature_cipher ||
              result.streaming_data.adaptive_formats[0]?.cipher
            ) {
              onProgress('manifest')
              const manifest = await this.createLocalDashManifest(result)
              if (!isCurrent()) return
              this.manifestSrc = manifest
              this.manifestMimeType = MANIFEST_TYPE_DASH
            } else {
              this.manifestSrc = null
              this.enableLegacyFormat()
            }
          } else {
            this.manifestSrc = null
            if (!enableSabr && this.legacyFormats.length === 0) {
              this.errorMessage = this.t('Video.Direct streaming unavailable')
              this.isLoading = false
              this.updateTitle()
              return
            }
            this.enableLegacyFormat()
          }
        }

        if (this.activeFormat === 'legacy' && (this.isLive || this.isPostLiveDvr || this.legacyFormats.length === 0)) {
          // Legacy wanted as default but unavailable
          showToast(this.t('Change Format.Legacy formats are not available for this video'))
          this.handleActiveFormatUnavailable()
        }

        if (this.smartDirect) {
          console.warn(`[TV-Playback] formats; dash=${!!this.manifestSrc && this.manifestMimeType === MANIFEST_TYPE_DASH}; legacy=${this.legacyFormats.length > 0}; initial=${this.activeFormat}`)
        }

        this.isLoading = false
        this.updateTitle()
      } catch (err) {
        if (!isCurrent()) return
        console.error(err)
        if (this.backendPreference === 'local' && this.backendFallback && !err.toString().includes('private') && !err.toString().includes('unavailable')) {
          const errorMessage = this.t('Local API Error (Click to copy)')
          showToast(`${errorMessage}: ${err}`, 10000, () => {
            copyToClipboard(err)
          })
          showToast(this.t('Falling back to Invidious API'))
          this.getVideoInformationInvidious()
        } else {
          this.isLoading = false

          if (!this.thumbnail) {
            this.thumbnail = this.getUnavailableVideoThumbnail()
          }
          this.errorMessage = err.message || err.toString()
        }
      }
    },

    getVideoInformationInvidious: function () {
      if (this.firstLoad) {
        this.isLoading = true
      }

      const requestedVideoId = this.videoId
      const generation = ++this.watchLoadGeneration
      const isCurrent = () => this.watchLoadGeneration === generation && this.videoId === requestedVideoId && this.$route.params.id === requestedVideoId
      this.watchLoadingMessage = this.t('Video.Loading Invidious fallback')
      return withPlaybackTimeout(() => invidiousGetVideoInformation(requestedVideoId), 20000)
        .then(async result => {
          if (!isCurrent()) return
          if (result.error) {
            throw new Error(result.error)
          }

          this.videoTitle = result.title
          this.videoViewCount = result.viewCount

          const subCount = parseLocalSubscriberCount(result.subCountText)
          if (!isNaN(subCount)) {
            this.channelSubscriptionCountText = subCount >= 10000 ? formatNumber(subCount, { notation: 'compact' }) : formatSubscriberCount(subCount)
          } else {
            this.channelSubscriptionCountText = ''
          }

          if (this.hideVideoLikesAndDislikes) {
            this.videoLikeCount = null
            this.videoDislikeCount = null
          } else {
            this.videoLikeCount = result.likeCount
            this.videoDislikeCount = result.dislikeCount
          }

          this.videoGenreIsMusic = result.genre === 'Music'

          this.channelId = result.authorId
          this.channelName = result.author
          const channelThumb = result.authorThumbnails[1]
          this.channelThumbnail = channelThumb ? youtubeImageUrlToInvidious(channelThumb.url, this.currentInvidiousInstanceUrl) : ''
          this.updateSubscriptionDetails({
            channelThumbnailUrl: channelThumb?.url,
            channelName: result.author,
            channelId: result.authorId
          })

          this.videoPublished = result.published * 1000
          this.videoDescriptionHtml = result.descriptionHtml
          const recommendedVideos = result.recommendedVideos

          // The recommended videos currently use yyyy-mm-ddThh:mm:ss for the published timestamp
          // whereas the rest of the API uses unix timestamps, correct that here
          recommendedVideos.forEach((video) => {
            if (typeof video.published === 'string') {
              video.published = Date.parse(video.published)
            }
          })

          // place watched recommended videos last
          this.recommendedVideos = recommendedVideos.sort(this.sortWatchedVideosLast)

          this.isLive = result.liveNow
          this.isFamilyFriendly = result.isFamilyFriendly
          this.isPostLiveDvr = !!result.isPostLiveDvr
          this.isUnlisted = !result.isListed
          this.contentDisclosures = null

          this.captions = sortCaptions(result.captions.map(caption => {
            return {
              url: this.currentInvidiousInstanceUrl + caption.url,
              label: caption.label,
              language: caption.language_code,
              mimeType: 'text/vtt'
            }
          }))

          if (!this.isLive && !this.isPostLiveDvr) {
            this.videoStoryboardSrc = `${this.currentInvidiousInstanceUrl}/api/v1/storyboards/${this.videoId}?height=90`
          }

          switch (this.thumbnailPreference) {
            case 'start':
              this.thumbnail = `${this.currentInvidiousInstanceUrl}/vi/${this.videoId}/maxres1.jpg`
              break
            case 'middle':
              this.thumbnail = `${this.currentInvidiousInstanceUrl}/vi/${this.videoId}/maxres2.jpg`
              break
            case 'end':
              this.thumbnail = `${this.currentInvidiousInstanceUrl}/vi/${this.videoId}/maxres3.jpg`
              break
            default:
              this.thumbnail = result.videoThumbnails[0].url
              break
          }

          let chapters = []
          if (!this.hideChapters) {
            chapters = this.extractChaptersFromDescription(result.description)

            if (chapters.length > 0) {
              this.addChaptersEndSeconds(chapters, result.lengthSeconds)

              // prevent vue from adding reactivity which isn't needed
              // as the chapter objects are read-only after this anyway
              // the chapters are checked for every timeupdate event that the player emits
              // this should lessen the performance and memory impact of the chapters
              chapters.forEach(Object.freeze)
            }
          }
          this.videoChapters = chapters
          this.videoChaptersKind = 'chapters'
          this.hlsAudioMetadata = []

          if (this.isLive || this.isPostLiveDvr) {
            // The live DASH manifest is currently unusable as it returns 403s after 1 minute of playback
            // so we have to use the HLS one for now.
            // Leaving the code here commented out in case we can use it again in the future
            // const url = `${this.currentInvidiousInstanceUrl}/api/manifest/dash/id/${this.videoId}`

            // // Proxying doesn't work for live or post live DVR DASH, so use HLS instead
            // // https://github.com/iv-org/invidious/pull/4589
            // if (this.proxyVideos) {

            this.streamingDataExpiryDate = this.extractExpiryDateFromStreamingUrl(result.adaptiveFormats[0].url)

            let hlsManifestUrl = result.hlsUrl

            if (this.proxyVideos) {
              const url = new URL(hlsManifestUrl)
              url.searchParams.set('local', 'true')
              hlsManifestUrl = url.toString()
            }

            this.manifestSrc = hlsManifestUrl
            this.manifestMimeType = MANIFEST_TYPE_HLS

            // The HLS manifests only contain combined audio+video streams, so we can't do audio only
            if (this.activeFormat === 'audio') {
              this.activeFormat = 'dash'
            }
            // } else {
            //   this.manifestSrc = url
            //   this.manifestMimeType = MANIFEST_TYPE_DASH
            // }

            this.legacyFormats = []

            if (this.activeFormat === 'legacy') {
              this.activeFormat = 'dash'
            }
          } else {
            this.videoLengthSeconds = result.lengthSeconds

            this.streamingDataExpiryDate = this.extractExpiryDateFromStreamingUrl(result.adaptiveFormats[0].url)

            this.legacyFormats = result.formatStreams.map(mapInvidiousLegacyFormat)

            if (!process.env.SUPPORTS_LOCAL_API || this.proxyVideos) {
              this.legacyFormats.forEach(format => {
                format.url = getProxyUrl(format.url)
              })
            }

            this.vrProjection = result.adaptiveFormats
              .find(stream => {
                return typeof stream.projectionType === 'string' &&
                  stream.projectionType !== 'RECTANGULAR'
              })
              ?.projectionType ?? null

            this.watchLoadingMessage = this.t('Video.Loading manifest')
            const manifest = await withPlaybackTimeout(() => this.createInvidiousDashManifest(result), 20000)
            if (!isCurrent()) return
            this.manifestSrc = manifest
            this.manifestMimeType = MANIFEST_TYPE_DASH
          }

          this.updateTitle()

          this.isLoading = false
        })
        .catch(err => {
          if (!isCurrent()) return
          console.error(err)
          if (process.env.SUPPORTS_LOCAL_API && this.backendPreference === 'invidious' && this.backendFallback) {
            const errorMessage = this.t('Invidious API Error (Click to copy)')
            showToast(`${errorMessage}: ${err}`, 10000, () => {
              copyToClipboard(err)
            })
            showToast(this.t('Falling back to Local API'))
            this.getVideoInformationLocal()
          } else {
            this.isLoading = false

            if (!this.thumbnail) {
              this.thumbnail = this.getUnavailableVideoThumbnail()
            }
            this.errorMessage = err.message || err.toString()
          }
        })
    },

    extractExpiryDateFromStreamingUrl: function (url) {
      const expireString = new URL(url).searchParams.get('expire')

      return new Date(parseInt(expireString) * 1000)
    },

    getUnavailableVideoThumbnail: function () {
      const backgroundColor = window.getComputedStyle(document.body).backgroundColor
      const isLightTheme = calculateColorLuminance(backgroundColor) === '#000000'

      return isLightTheme
        ? UNAVAILABLE_VIDEO_THUMBNAILS.light
        : UNAVAILABLE_VIDEO_THUMBNAILS.dark
    },

    /**
     * @param {string?} description
     */
    extractChaptersFromDescription: function (description) {
      if (description == null) { return [] }

      /** @type {{title: string, timestamp: string, startSeconds: number, endSeconds: number}[]} */
      const chapters = []

      // HH:MM:SS Text
      // MM:SS Text
      // HH:MM:SS - Text // separator is one of '-', '–', '•', '—'
      // MM:SS - Text
      // HH:MM:SS - HH:MM:SS - Text // end timestamp is ignored, separator is one of '-', '–', '—'
      // HH:MM - HH:MM - Text // end timestamp is ignored
      const chapterMatches = description.matchAll(/^(?<timestamp>((?<hours>\d+):)?(?<minutes>\d+):(?<seconds>\d+))(\s*[–—-]\s*(?:\d+:){1,2}\d+)?\s+([–—•-]\s*)?(?<title>.+)$/gm)

      for (const { groups } of chapterMatches) {
        let start = 60 * Number(groups.minutes) + Number(groups.seconds)

        if (groups.hours) {
          start += 3600 * Number(groups.hours)
        }

        // replace previous chapter with current one if they have an identical start time
        if (chapters.length > 0 && chapters[chapters.length - 1].startSeconds === start) {
          chapters.pop()
        }

        chapters.push({
          title: groups.title.trim(),
          timestamp: groups.timestamp,
          startSeconds: start,
          endSeconds: 0
        })
      }

      return chapters
    },

    addChaptersEndSeconds: function (chapters, videoLengthSeconds) {
      for (let i = 0; i < chapters.length - 1; i++) {
        chapters[i].endSeconds = chapters[i + 1].startSeconds
      }
      chapters.at(-1).endSeconds = videoLengthSeconds
    },

    /**
     * @param {number} currentSeconds
     */
    handleTimeUpdate: function (currentSeconds) {
      this.musicCurrentTime = currentSeconds
      if (this.sabrRecoveryVideoId === this.videoId && this.sabrRecoveryAttempts > 0 && currentSeconds >= this.sabrRecoveryPosition + 60) {
        this.sabrRecoveryAttempts = 0
      }
      this.updateCurrentChapter(currentSeconds)
      if (this.rememberHistory && !this.isUpcoming && this.$refs.player?.hasLoaded && !this.$refs.player.isPaused()) {
        this.accountWatchTracker?.update(currentSeconds)
      }
    },

    updateCurrentChapter: function (currentSeconds) {
      const chapters = this.videoChapters

      if (this.hideChapters || chapters.length === 0) {
        return
      }

      const currentChapterStart = chapters[this.videoCurrentChapterIndex].startSeconds

      if (currentSeconds !== currentChapterStart) {
        let i = currentSeconds < currentChapterStart ? 0 : this.videoCurrentChapterIndex

        for (; i < chapters.length; i++) {
          if (currentSeconds < chapters[i].endSeconds) {
            this.videoCurrentChapterIndex = i
            break
          }
        }
      }
    },

    addToHistory: function (watchProgress) {
      const videoData = {
        videoId: this.videoId,
        title: this.videoTitle,
        author: this.channelName,
        authorId: this.channelId,
        published: this.videoPublished,
        description: this.videoDescription,
        viewCount: this.videoViewCount,
        lengthSeconds: this.videoLengthSeconds,
        watchProgress: watchProgress,
        timeWatched: Date.now(),
        isLive: false,
        type: 'video',
      }

      this.updateHistory(videoData)
    },

    handleWatchProgressManualSave() {
      // Should be called by manual action, settings should be checked in UI
      this._saveWatchProgress()
      showToast(this.t('Video.Watched Progress Saved'))
    },
    handleWatchProgressAutoSave() {
      if (!this.rememberHistory || !this.autosaveWatchedProgress) { return }
      this._saveWatchProgress()
    },
    handleWatchProgressAutoSaveWhenProgressEnabled() {
      if (!this.rememberHistory || !this.watchedProgressSavingEnabled) { return }
      this._saveWatchProgress()
    },
    _saveWatchProgress() {
      if (!this.canSaveWatchProgress) { return }
      if (!this.$refs.player?.hasLoaded) { return }

      const currentTime = this.getWatchedProgress()
      const payload = {
        videoId: this.videoId,
        watchProgress: currentTime
      }
      this.updateWatchProgress(payload)
    },

    handlePlaylistPersisting: function () {
      // Only save playlist ID if enabled, and it's not special video types
      if (!(this.rememberHistory && this.saveVideoHistoryWithLastViewedPlaylist)) { return }
      if (this.isUpcoming || this.isLive) { return }

      this.updateLastViewedPlaylist({
        videoId: this.videoId,
        // Whether there is a playlist ID or not, save it
        lastViewedPlaylistId: this.playlistId,
        lastViewedPlaylistType: this.playlistType,
        lastViewedPlaylistItemId: this.playlistItemId,
      })
    },

    /**
     * @param {{ videoId: string }} a
     * @param {{ videoId: string }} b
     */
    sortWatchedVideosLast: function (a, b) {
      const aWasWatched = this.isRecommendedVideoWatched(a.videoId)
      const bWasWatched = this.isRecommendedVideoWatched(b.videoId)

      if (aWasWatched && !bWasWatched) {
        return 1
      } else if (!aWasWatched && bWasWatched) {
        return -1
      } else {
        return 0
      }
    },

    isRecommendedVideoWatched: function (videoId) {
      return Object.hasOwn(this.$store.getters.getHistoryCacheById, videoId)
    },

    handleVideoLoaded: function () {
      // Only used one time = remove after use
      this.oneTimeTimestamp = null

      // will trigger again if you switch formats or change legacy quality
      // Check isUpcoming to avoid marking upcoming videos as watched if the user has only watched the trailer
      if (!this.videoPlayerLoaded && !this.isUpcoming) {
        this.videoPlayerLoaded = true

        if (this.rememberHistory) {
          if (this.timestamp) {
            this.addToHistory(this.timestamp)
          } else if (this.historyEntryExists) {
            this.addToHistory(this.historyEntry.watchProgress)
          } else {
            this.addToHistory(0)
          }

          // Must be called AFTER history entry inserted
          // Otherwise the value is not saved for first time watched videos
          this.handlePlaylistPersisting()
        }

        this.updateLocalPlaylistLastPlayedAtSometimes()
      }
    },

    checkIfPlaylist: function () {
      if (this.$route.query == null) {
        this.watchingPlaylist = false
        return
      }

      this.playlistId = this.$route.query.playlistId
      this.playlistItemId = this.$route.query.playlistItemId

      if (this.playlistId == null || this.playlistId.length === 0) {
        this.playlistType = ''
        this.playlistItemId = null
        this.watchingPlaylist = false
        return
      }

      // `playlistId` present
      if (this.selectedUserPlaylist != null) {
        // If the page is accessed through navigation via router history, 'playlistId' is still specified
        // but the video could have been removed from the playlist in the meantime
        if (!this.selectedUserPlaylist.videos.some((video) => video.videoId === this.videoId)) {
          this.playlistId = ''
          this.playlistType = ''
          this.playlistItemId = null
          this.watchingPlaylist = false
          return
        }

        // If playlist ID matches a user playlist, it must be user playlist
        this.playlistType = 'user'
        this.watchingPlaylist = true
        return
      }

      // Still possible to be a user playlist from history
      // (but user playlist could be already removed)
      this.playlistType = this.$route.query.playlistType
      if (this.playlistType !== 'user') {
        // Remote playlist
        this.playlistItemId = null
        this.watchingPlaylist = true
        return
      }

      // At this point `playlistType === 'user'`
      // But the playlist might be already removed
      if (this.selectedUserPlaylist == null) {
        // Clear playlist data so that watch history will be properly updated
        this.playlistId = ''
        this.playlistType = ''
        this.playlistItemId = null
      }
      this.watchingPlaylist = this.selectedUserPlaylist != null
    },

    checkIfTimestamp: function () {
      const oneTimeTimestamp = parseInt(this.$route.query.oneTimeTimestamp)
      this.oneTimeTimestamp = isNaN(oneTimeTimestamp) || oneTimeTimestamp < 0 ? null : oneTimeTimestamp

      const timestamp = parseInt(this.$route.query.timestamp)
      this.timestamp = isNaN(timestamp) || timestamp < 0 ? null : timestamp
    },

    handleFormatChange: function (format) {
      switch (format) {
        case 'dash':
          this.enableDashFormat()
          break
        case 'legacy':
          this.enableLegacyFormat()
          break
        case 'audio':
          this.enableAudioFormat()
          break
      }
    },

    enableDashFormat: function () {
      if (this.activeFormat === 'dash') {
        return
      }

      if (this.manifestSrc === null) {
        showToast(this.t('Change Format.Dash formats are not available for this video'))
        return
      }

      this.activeFormat = 'dash'
    },

    enableLegacyFormat: function () {
      if (this.activeFormat === 'legacy') {
        return
      }

      if (this.isLive || this.isPostLiveDvr || this.legacyFormats.length === 0) {
        showToast(this.t('Change Format.Legacy formats are not available for this video'))
        return
      }

      this.activeFormat = 'legacy'
    },

    enableAudioFormat: function () {
      if (this.activeFormat === 'audio') {
        return
      }

      if (this.manifestSrc === null ||
        ((this.isLive || this.isPostLiveDvr) &&
        // The WEB HLS manifests only contain combined audio and video files, so we can't do audio only
        // The IOS HLS manifests have audio-only streams
          this.manifestMimeType === MANIFEST_TYPE_HLS && !this.manifestSrc.includes('/demuxed/1'))) {
        showToast(this.t('Change Format.Audio formats are not available for this video'))
        return
      }

      this.activeFormat = 'audio'
    },

    handleVideoEnded: function () {
      this.handleWatchProgressAutoSaveWhenProgressEnabled()
      if (!this.autoplayEnabled) {
        return
      }

      if (this.blockVideoAutoplay) {
        showToast(this.t('Autoplay Interruption Timer',
          this.defaultAutoplayInterruptionIntervalHours,
          {
            autoplayInterruptionIntervalHours: this.defaultAutoplayInterruptionIntervalHours
          }),
        3_600_000
        )
        this.resetAutoplayInterruptionTimeout()
        return
      }

      if (this.watchingPlaylist && this.$refs.watchVideoPlaylist?.shouldStopDueToPlaylistEnd) {
        // Let `watchVideoPlaylist` handle end of playlist, no countdown needed
        this.$refs.watchVideoPlaylist.playNextVideo()
        return
      }

      let nextVideoId = null
      if (!this.watchingPlaylist) {
        nextVideoId = this.nextRecommendedVideo?.videoId
        if (!nextVideoId) {
          return
        }
      }

      const nextVideoInterval = this.defaultInterval
      this.playNextTimeout = setTimeout(() => {
        const player = this.$refs.player

        if (player?.isPaused()) {
          if (this.watchingPlaylist) {
            this.$refs.watchVideoPlaylist.playNextVideo()
          } else {
            this.$router.push({
              path: `/watch/${nextVideoId}`,
              query: this.$route.query.music === '1' ? { music: '1' } : {}
            })
            showToast(this.t('Playing Next Video'))
          }
        }
        this.playNextTimeout = null
      }, nextVideoInterval * 1000)

      if (nextVideoInterval > 0) {
        // No countdown for 0s interval
        showToast(
          ({ remainingMs }) => {
            const countDownTimeLeftInSecond = remainingMs / 1000
            return this.t('Playing Next Video Interval', { nextVideoInterval: countDownTimeLeftInSecond }, countDownTimeLeftInSecond)
          },
          // So that we don't see last countdown text like 0/N
          nextVideoInterval * 1000,
          this.abortAutoplayCountdown,
        )
      }
    },

    // Skip to the next video if in a playlist
    // else next recommended video if autoplay enabled
    handleSkipToNext: function () {
      if (this.watchingPlaylist) {
        this.$refs.watchVideoPlaylist?.playNextVideo()
      } else if (!this.hideRecommendedVideos && this.nextRecommendedVideo) {
        this.$router.push({
          path: `/watch/${this.nextRecommendedVideo.videoId}`,
          query: this.$route.query.music === '1' ? { music: '1' } : {}
        })
        showToast(this.t('Playing Next Video'))
      }
    },

    // Skip to the previous video in a playlist
    handleSkipToPrev: function () {
      this.$refs.watchVideoPlaylist?.playPreviousVideo()
    },

    abortAutoplayCountdown: function (hideToast = false) {
      clearTimeout(this.playNextTimeout)
      clearInterval(this.playNextCountDownIntervalId)
      this.playNextTimeout = null

      if (!hideToast) {
        showToast(this.t('Canceled next video autoplay'))
      }
    },

    handleRouteChange: function () {
      this.accountWatchTracker = null
      this.abortAutoplayCountdown(true)
      this.handleWatchProgressAutoSave()
    },

    /**
     * @param {import('shaka-player/dist/shaka-player.ui').default.util.Error} error
     */
    handlePlayerError: function (error) {
      // the error is logged to the console inside the player so we don't have to do it here

      const { Code } = shaka.util.Error

      if (error.code === Code.HTTP_ERROR) {
        if (error.data[1]?.message === 'Failed to fetch' && !navigator.onLine) {
          // Internet connection was lost, do nothing on our side as
          // shaka-player will keep trying until the internet connection returns and resume playback automatically when it does
          return
        }
      } else if (error.code === Code.BAD_HTTP_STATUS) {
        switch (error.data[1]) {
          case 429:
            this.handleWatchProgressAutoSaveWhenProgressEnabled()

            this.errorMessage = '[BAD_HTTP_STATUS: 429] Ratelimited'
            return
          case 403: {
            // Only fixed client labels and a boolean: never log a media URL or token.
            const sources = ['tv-session', 'tv-samsung', 'tv-downgraded', 'visionos', 'ios', 'android-vr', 'web', 'authenticated-embedded', 'embedded']
            const source = sources.includes(this.selectedPlayer) ? this.selectedPlayer : 'other'
            console.warn(`[TV-Playback] media=403; source=${source}; loaded=${this.videoPlayerLoaded === true}`)
            this.handleWatchProgressAutoSaveWhenProgressEnabled()

            // In direct mode, try the next anonymous client after a media 403.
            if (!this.sabrPlaybackEnabled && this.videoPlayerLoaded && !this.isReloadingView && !this.sabrRecoveryPending &&
                (this.sabrRecoveryVideoId !== this.videoId || this.sabrRecoveryAttempts < 2)) {
              const stage = this.smartDirect ? this.smartNextStage : this.selectedPlayer === 'ios' ? 1 : this.selectedPlayer === 'android-vr' ? 2 : null
              if (stage !== null) {
                this.onSabrReloadRequested(stage, '403')
                return
              }
            }

            // A mid-playback SABR media 403 can otherwise strand the player.
            // Retry at most twice, preferring complete direct DASH formats when available.
            if (this.sabrData && this.videoPlayerLoaded && !this.isReloadingView &&
                !this.sabrRecoveryPending && (this.sabrRecoveryVideoId !== this.videoId || this.sabrRecoveryAttempts < 2)) {
              console.warn('SABR: media request was rejected with HTTP 403.')
              this.onSabrReloadRequested(0, '403')
              return
            }

            // A playable response may fail at the media server. Try the next
            // client once: authenticated TV embed → anonymous embed → VR → Web.
            if (this.selectedPlayer !== 'web' && !this.videoPlayerLoaded && !this.isReloadingView) {
              const nextStage = this.smartDirect
                ? this.smartNextStage
                : !this.sabrPlaybackEnabled
                    ? (this.selectedPlayer === 'ios' ? 1 : 2)
                    : (this.selectedPlayer === 'authenticated-embedded' ? 1 : this.selectedPlayer === 'embedded' ? 2 : 3)
              this.watchRecoveryReason = '403'
              this.selectedPlayer = 'web'
              this.reloadView(nextStage).catch(() => { this.errorMessage = '[BAD_HTTP_STATUS: 403] Playback request was rejected.' })
              return
            }

            if (new Date() > this.streamingDataExpiryDate) {
              this.errorMessage = '[BAD_HTTP_STATUS: 403] YouTube watch session expired. Please reopen this video.'
              this.customErrorIcon = ['fas', 'clock']
              return
            }

            if (this.videoGenreIsMusic) {
              this.errorMessage = '[BAD_HTTP_STATUS: 403] Potential causes: IP block, streaming URL deciphering failed or music video geo-block'
            } else {
              this.errorMessage = '[BAD_HTTP_STATUS: 403] Potential causes: IP block or streaming URL deciphering failed'
            }
            return
          }
        }
      } else if (error.code === Code.VIDEO_ERROR) {
        // Shaka's VIDEO_ERROR wraps the HTML media element's error. Log only
        // its standardized numeric code; the accompanying browser message can
        // contain a URL and must not be forwarded.
        const mediaCode = [1, 2, 3, 4].includes(error.data?.[0]) ? error.data[0] : 'unknown'
        const format = ['dash', 'legacy', 'audio'].includes(this.activeFormat) ? this.activeFormat : 'other'
        console.warn(`[TV-Playback] media=video-error; code=${mediaCode}; format=${format}; loaded=${this.videoPlayerLoaded === true}`)
        if (mediaCode === 1 || (mediaCode === 2 && !navigator.onLine)) return
        // Keep the current authenticated response if it also produced a DASH
        // manifest. A native progressive failure does not prove DASH will fail.
        if (this.smartDirect && this.activeFormat === 'legacy' && this.manifestSrc && this.manifestMimeType === MANIFEST_TYPE_DASH) {
          console.warn('[TV-Playback] recovery=existing-dash')
          this.enableDashFormat()
          return
        }
        if (this.smartDirect && Number.isInteger(this.smartNextStage) && this.smartNextStage > 0) {
          this.handleWatchProgressAutoSaveWhenProgressEnabled()
          if (this.sabrRecoveryVideoId === this.videoId && this.sabrRecoveryAttempts >= 2) {
            this.errorMessage = '[VIDEO_ERROR] Playback could not recover. Please reload the video.'
            return
          }
          // An error can arrive while reloadView is still unwinding. Queue it
          // once and drain only after the current reload and route change end.
          this.pendingMediaRecovery = { videoId: this.videoId, stage: this.smartNextStage }
          this.flushPendingMediaRecovery()
          return
        }
        if (this.activeFormat === 'legacy') {
          if (new Date() > this.streamingDataExpiryDate) {
            this.handleWatchProgressAutoSaveWhenProgressEnabled()

            this.errorMessage = '[VIDEO_ERROR] YouTube watch session expired. Please reopen this video.'
            this.customErrorIcon = ['fas', 'clock']
            return
          }
        }
      }

      this.handleActiveFormatUnavailable()
    },

    handleActiveFormatUnavailable: function() {
      if (this.isLive || this.isPostLiveDvr) {
        // live streams don't have legacy formats, so only switch between dash and audio

        if (this.activeFormat === 'dash') {
          console.error('Unable to play DASH formats. Reverting to audio formats...')
          this.enableAudioFormat()
        } else {
          console.error('Unable to play audio formats. Reverting to DASH formats...')
          this.enableDashFormat()
        }
      } else {
        // loop through formats DASH -> legacy -> audio -> DASH

        switch (this.activeFormat) {
          case 'dash':
            console.error('Unable to play DASH formats. Reverting to legacy formats...')
            this.enableLegacyFormat()
            break
          case 'legacy':
            console.error('Unable to play legacy formats. Reverting to audio formats...')
            this.enableAudioFormat()
            break
          case 'audio':
            console.error('Unable to play audio formats. Reverting to DASH formats...')
            this.enableDashFormat()
            break
        }
      }
    },

    /**
     * @param {import('youtubei.js').YT.VideoInfo} videoInfo
     * @param {boolean} includeThumbnails
     * @param {boolean} directOnly
     */
    createLocalDashManifest: async function (videoInfo, includeThumbnails = false, directOnly = false) {
      const xmlData = await withPlaybackTimeout(() => videoInfo.toDash({
        format_filter: directOnly
          ? format => !isDirectDashFormat(format) ||
            !isGoogleVideoDirect({ url: format.url, signatureCipher: format.signature_cipher, cipher: format.cipher })
          : undefined,
        manifest_options: {
          include_thumbnails: includeThumbnails,
        },
      }), 20000)

      return `data:application/dash+xml;charset=UTF-8,${encodeURIComponent(xmlData)}`
    },

    /**
     * @param {import('youtubei.js').IParsedResponse} videoInfo
     * @param {string} poToken
     * @param {SabrData['clientInfo']} clientInfo
     * @param {import('../../helpers/player/SabrManifestParser').SabrManifest['storyboards']} storyboards
     */
    createLocalSabrManifest: function (videoInfo, poToken, clientInfo, storyboards) {
      const url = new URL(videoInfo.streaming_data.server_abr_streaming_url)
      url.searchParams.set('alr', 'yes')
      url.searchParams.set('cpn', videoInfo.cpn)

      this.sabrData = {
        url: url.toString(),
        poToken,
        ustreamerConfig: videoInfo.player_config.media_common_config.media_ustreamer_request_config.video_playback_ustreamer_config,
        clientInfo
      }

      /** @type {import('../../helpers/player/SabrManifestParser').SabrManifest} */
      const sabrManifest = {
        // Different formats have different durations and
        // use of slightly longer duration in PresentationTimeline causes player to stuck at the end
        duration: Math.min(...videoInfo.streaming_data.adaptive_formats.map(f => f.approx_duration_ms)) / 1000,
        formats: videoInfo.streaming_data.adaptive_formats.map((format) => ({
          itag: format.itag,
          lastModified: format.last_modified_ms,
          mimeType: format.mime_type,
          xtags: format.xtags,
          bitrate: format.bitrate,
          initRange: format.init_range,
          indexRange: format.index_range,
          width: format.width,
          height: format.height,
          frameRate: format.fps,
          quality: format.quality,
          language: format.language,
          audioSampleRate: format.audio_sample_rate,
          audioChannels: format.audio_channels,
          isDrc: format.is_drc,
          isVoiceBoost: format.is_vb,
          isOriginal: format.is_original,
          isDubbed: format.is_dubbed,
          isAutoDubbed: format.is_auto_dubbed,
          isDescriptive: format.is_descriptive,
          isSecondary: format.is_secondary,
          spatialAudio: !!format.spatial_audio_type,
          label: format.audio_track?.display_name,
          colorTransferCharacteristics: format.color_info?.transfer_characteristics,
          colorPrimaries: format.color_info?.primaries
        })),
        captions: this.captions,
        chapters: this.videoChapters,
        storyboards
      }

      return `data:${MANIFEST_TYPE_SABR},${encodeURIComponent(JSON.stringify(sabrManifest))}`
    },

    createInvidiousDashManifest: async function (result) {
      let url = `${this.currentInvidiousInstanceUrl}/api/manifest/dash/id/${this.videoId}`

      // If we are in Electron,
      // we can use YouTube.js' DASH manifest generator to generate the manifest.
      // Using YouTube.js' gives us support for multiple audio tracks (currently not supported by Invidious)
      if (process.env.SUPPORTS_LOCAL_API) {
        const adaptiveFormats = await this.getAdaptiveFormatsInvidious(result)

        /** @type {import('youtubei.js').Misc.Format[]} */
        const formats = []

        /** @type {import('youtubei.js').Misc.Format[]} */
        const audioFormats = []

        let hasMultipleAudioTracks = false

        for (const format of adaptiveFormats) {
          const localFormat = convertInvidiousToLocalFormat(format)

          if (localFormat.has_audio) {
            audioFormats.push(localFormat)

            if (localFormat.is_dubbed || localFormat.is_descriptive || localFormat.is_secondary || localFormat.is_auto_dubbed) {
              hasMultipleAudioTracks = true
            }
          }

          formats.push(localFormat)
        }

        if (hasMultipleAudioTracks) {
          // match YouTube's local API response with English
          const languageNames = new Intl.DisplayNames('en-US', { type: 'language', languageDisplay: 'standard' })
          for (const format of audioFormats) {
            this.generateAudioTrackFieldInvidious(format, languageNames)
          }
        }

        const manifest = await generateInvidiousDashManifestLocally(formats)

        url = `data:application/dash+xml;charset=UTF-8,${encodeURIComponent(manifest)}`
      } else if (this.proxyVideos) {
        url += '?local=true'
      }

      return url
    },

    /**
     * @param {import('youtubei.js').Misc.Format} format
     * @param {Intl.DisplayNames} languageNames
     */
    generateAudioTrackFieldInvidious: function (format, languageNames) {
      let type

      // use the same id numbers as YouTube (except -1, when we aren't sure what it is)
      let idNumber

      if (format.is_descriptive) {
        type = ' descriptive'
        idNumber = 2
      } else if (format.is_dubbed) {
        type = ''
        idNumber = 3
      } else if (format.is_original) {
        type = ' original'
        idNumber = 4
      } else if (format.is_secondary) {
        type = ' secondary'
        idNumber = 6
      } else if (format.is_auto_dubbed) {
        type = ''
        idNumber = 10
      } else {
        type = ' alternative'
        idNumber = -1
      }

      const languageName = languageNames.of(format.language)

      format.audio_track = {
        audio_is_default: !!format.is_original,
        id: `${format.language}.${idNumber}`,
        display_name: `${languageName}${type}`
      }
    },

    getAdaptiveFormatsInvidious: async function (existingInfoResult = null) {
      let result
      if (existingInfoResult) {
        result = existingInfoResult
      } else {
        result = await invidiousGetVideoInformation(this.videoId)
      }

      result.adaptiveFormats.forEach((format) => {
        format.bitrate = parseInt(format.bitrate)

        // audio streams don't have a size property
        if (typeof format.size === 'string') {
          const [stringWidth, stringHeight] = format.size.split('x')

          format.width = parseInt(stringWidth)
          format.height = parseInt(stringHeight)
        }
      })

      return result.adaptiveFormats
    },

    /**
     * @param {import('youtubei.js/dist/src/parser/classes/PlayerStoryboardSpec').StoryboardData} storyboardInfo
     * @returns {string}
     */
    createLocalStoryboardUrls: function (storyboardInfo) {
      const results = buildVTTFileLocally(storyboardInfo, this.videoLengthSeconds)

      return `data:text/vtt;charset=utf-8,${encodeURIComponent(results)}`
    },

    /**
     * @param {import('youtubei.js').YTNodes.PlayerCaptionsTracklist} captions
     * @param {Set<string>} userLanguages
     * @returns {null|{ url: string, label: string, language: string, mimeType: string, isAutotranslated: boolean }}
     */
    getTranslatedLocaleCaption: function (captions, userLanguages) {
      // check if we can translate to the users language
      const translationLanguage = captions.translation_languages.find(language => userLanguages.has(language.language_code))

      let translationName, translationCode
      // otherwise just fallback to the FreeTube display language and hope that YouTube will be able to handle it
      if (!translationLanguage) {
        translationName = this.t('Locale Name')
        translationCode = userLanguages.values().next().value
      } else {
        translationName = translationLanguage.language_name.text
        translationCode = translationLanguage.language_code
      }

      let trackToTranslate

      const autoGeneratedCaptionTrack = captions.caption_tracks.find(track => track.kind === 'asr')
      if (autoGeneratedCaptionTrack) {
        // Check if there is a user uploaded caption track in the language of the video, as that is more trustworthy than auto-generated captions
        const userUploadedCaptionTrack = captions.caption_tracks.find(track => track.kind !== 'asr' && track.language_code === autoGeneratedCaptionTrack.language_code)

        // Fallback to the auto-generated track if there is no user uploaded one that matches the video language
        trackToTranslate = userUploadedCaptionTrack ?? autoGeneratedCaptionTrack
      } else {
        // if there is no auto-generated track choose the first translatable track
        trackToTranslate = captions.caption_tracks.find(track => track.is_translatable) ?? captions.caption_tracks[0]
      }

      const url = new URL(trackToTranslate.base_url)
      // Requesting fmt=vtt with the tlang parameter set returns HTTP 429 errors, but requesting srt instead seems to work
      url.searchParams.set('fmt', 'srt')
      url.searchParams.set('tlang', translationCode)

      const label = this.t('Video.Player.TranslatedCaptionTemplate', {
        language: translationName,
        originalLanguage: trackToTranslate.name.text
      })

      return {
        id: `${trackToTranslate.vss_id}.${translationCode}`,
        url: url.toString(),
        label,
        language: translationCode,
        mimeType: 'text/srt',
        isAutotranslated: true
      }
    },

    pausePlayer: function () {
      const player = this.$refs.player

      if (player && !player.isPaused()) {
        player.pause()
      }
    },

    getWatchedProgress: function () {
      const player = this.$refs.player

      if (!this.isLoading && player?.hasLoaded) {
        return player.getCurrentTime()
      }

      return 0
    },

    getTimestamp: function () {
      return Math.floor(this.getWatchedProgress())
    },

    getPlaylistState: function () {
      return this.$refs.watchVideoPlaylist?.getState() ??
        { index: -1, reverse: false, shuffle: false, loop: false }
    },

    updateTitle: function () {
      this.setAppTitle(this.videoTitle)
    },

    isHiddenVideo: function (forbiddenTitles, channelsHiddenIdSet, video) {
      return channelsHiddenIdSet.has(video.authorId) ||
      (video.collaborators?.length > 0 && channelsHiddenIdSet.has(video.collaborators[0].id)) ||
        channelsHiddenIdSet.has(video.author) ||
        forbiddenTitles.some((text) => video.title?.toLowerCase().includes(text)) ||
        forbiddenTitles.some((text) => video.author?.toLowerCase().includes(text))
    },

    toggleAutoplay: function() {
      if (this.autoplayEnabled && this.playNextTimeout) {
        this.abortAutoplayCountdown()
      }

      if (this.watchingPlaylist) {
        this.autoplayNextPlaylistVideo = !this.autoplayEnabled
      } else {
        this.autoplayNextRecommendedVideo = !this.autoplayEnabled
      }
    },

    updateLocalPlaylistLastPlayedAtSometimes() {
      if (this.selectedUserPlaylist == null) { return }

      const playlist = this.selectedUserPlaylist
      this.updatePlaylistLastPlayedAt({ _id: playlist._id })
    },

    resetAutoplayInterruptionTimeout() {
      clearTimeout(this.autoplayInterruptionTimeout)
      this.autoplayInterruptionTimeout = setTimeout(() => { this.blockVideoAutoplay = true }, this.defaultAutoplayInterruptionIntervalHours * 3_600_000)
      this.blockVideoAutoplay = false
    },

    updatePlaybackRate(newRate) {
      this.currentPlaybackRate = newRate
    },

    destroyPlayer: async function() {
      const uiState = await this.$refs.player.destroyPlayer()
      this.startNextVideoInFullscreen = uiState.startNextVideoInFullscreen
      this.startNextVideoInFullwindow = uiState.startNextVideoInFullwindow
      this.startNextVideoInPip = uiState.startNextVideoInPip
    },

    async saveWatchProgressForReload() {
      const timestamp = this.getTimestamp()
      if (timestamp > 0) {
        // Reload at the middle should restart at current timestamp
        try {
          await this.$router.replace({
            path: this.$route.path,
            query: { ...this.$route.query, oneTimeTimestamp: timestamp },
          })
        } catch (failure) {
          if (isNavigationFailure(failure, NavigationFailureType.duplicated)) {
            // Already on route with same timestamp, allow reloadView to run instead
          } else {
            throw failure
          }
        }
      }
    },

    onManualReloadRequested: throttle(async function () {
      this.sabrRecoveryAttempts = 0
      this.pendingMediaRecovery = null
      this.sabrRecoveryDeferred = false
      this.sabrResumeVideoId = null
      this.watchRecoveryReason = ''
      await this.saveWatchProgressForReload()
      await this.reloadView()
    }, 1000),

    flushPendingMediaRecovery() {
      if (this.isReloadingView || this.sabrRecoveryPending || !this.pendingMediaRecovery) return
      const pending = this.pendingMediaRecovery
      this.pendingMediaRecovery = null
      if (pending.videoId !== this.videoId || this.$route.params.id !== pending.videoId) return
      this.onSabrReloadRequested(pending.stage, 'media')
    },

    async onSabrReloadRequested(playerFallbackStage = 0, reason = '') {
      if (this.isReloadingView || this.sabrRecoveryPending || this.$route.params.id !== this.videoId) return
      const player = this.$refs.player
      if (!player) return
      if (this.sabrRecoveryVideoId !== this.videoId) {
        this.sabrRecoveryVideoId = this.videoId
        this.sabrRecoveryAttempts = 0
      }
      // A media error or 403 can itself pause the player. Do not strand its
      // recovery waiting for another play event; still preserve the paused
      // state on the replacement player rather than forcing autoplay.
      if (reason !== 'media' && reason !== '403' && player.hasLoaded && player.isPaused()) {
        this.sabrRecoveryDeferred = true
        this.sabrRecoveryDeferredStage = playerFallbackStage
        this.sabrRecoveryDeferredReason = reason === '403' ? '403' : ''
        return
      }
      this.sabrRecoveryDeferred = false
      if (this.sabrRecoveryAttempts >= 2) {
        console.warn('SABR: automatic recovery stopped after repeated reloads.')
        showToast('Playback could not recover. Try reloading the player manually.', 10000)
        return
      }
      const id = this.videoId
      const position = this.getTimestamp()
      this.sabrRecoveryAttempts++
      this.watchRecoveryReason = reason === '403' ? '403' : ''
      this.sabrRecoveryPosition = position
      this.sabrResumeVideoId = player.isPaused() ? null : id
      this.sabrRecoveryPending = true
      try {
        // Pass the position without rewriting the route and triggering its watcher.
        await this.reloadView(playerFallbackStage, position)
      } catch {
        this.sabrResumeVideoId = null
        if (this.$route.params.id === id) showToast('Could not reload playback. Try reloading manually.', 10000)
      } finally {
        this.sabrRecoveryPending = false
        this.flushPendingMediaRecovery()
      }
    },

    ...mapActions([
      'updateHistory',
      'updateWatchProgress',
      'updateLastViewedPlaylist',
      'updatePlaylistLastPlayedAt',
      'updateSubscriptionDetails',
    ]),

    ...mapMutations([
      'setAppTitle'
    ])
  }
})
