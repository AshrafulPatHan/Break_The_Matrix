(() => {
  "use strict";

  /* ------------------------------------------------------------------------ */
  /* Configuration & sample content                                           */
  /* ------------------------------------------------------------------------ */

  const MAX_CHARS = 5000;
  const WAVE_BAR_COUNT = 64;
  const SHOWCASE_BAR_COUNT = 34;
  const REQUEST_TIMEOUT_MS = 120_000;
  const SPEED_PRESETS = [0.75, 1, 1.25, 1.5];

  const SAMPLES = {
    greeting:
      "আসসালামু আলাইকুম! কেমন আছেন আপনি? আশা করি ভালো আছেন। আজকের দিনটি আপনার জন্য শুভ ও সফল হোক।",
    inspiration:
      "স্বপ্ন দেখাই সবকিছুর শুরু। ছোট ছোট ধাপে এগিয়ে চললে একদিন বড় লক্ষ্যেও পৌঁছানো সম্ভব। তাই কখনো হাল ছাড়বেন না।",
    patriotism:
      "আমার সোনার বাংলা, আমি তোমায় ভালোবাসি। চিরদিন তোমার আকাশ, তোমার বাতাস, আমার প্রাণে বাজায় বাঁশি।",
  };

  /* ------------------------------------------------------------------------ */
  /* DOM references                                                           */
  /* ------------------------------------------------------------------------ */

  const $ = (id) => document.getElementById(id);

  const els = {
    input: $("text-input"),
    editorWrap: $("editor-wrap"),
    charCount: $("char-count"),
    clearBtn: $("clear-btn"),
    sampleBtns: Array.from(document.querySelectorAll(".chip[data-sample]")),
    errorBanner: $("error-banner"),
    errorText: $("error-text"),
    errorClose: $("error-close"),
    generateBtn: $("generate-btn"),
    generateLabel: $("generate-label"),
    player: $("player"),
    trackTitle: $("track-title"),
    downloadBtn: $("download-btn"),
    waveform: $("waveform"),
    waveBase: $("wave-base"),
    waveFill: $("wave-fill"),
    playBtn: $("play-btn"),
    seek: $("seek"),
    currentTime: $("current-time"),
    duration: $("duration"),
    speedBtns: Array.from(document.querySelectorAll(".speed-btn")),
    playerStatus: $("player-status"),
    audio: $("audio"),
    toast: $("toast"),
    showcaseWave: $("showcase-wave"),
  };

  const state = {
    isGenerating: false,
    hasAudio: false,
    objectUrl: null,
    fileName: "bangla-voice.mp3",
    rate: 1,
    toastTimer: null,
  };

  /* ------------------------------------------------------------------------ */
  /* Small helpers                                                            */
  /* ------------------------------------------------------------------------ */

  const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

  function toBnDigits(value) {
    return String(value).replace(/\d/g, (digit) => BN_DIGITS[Number(digit)]);
  }

  function formatCount(value) {
    return toBnDigits(String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ","));
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "০:০০";
    const total = Math.floor(seconds);
    const minutes = Math.floor(total / 60);
    const secs = total % 60;
    return `${toBnDigits(minutes)}:${toBnDigits(String(secs).padStart(2, "0"))}`;
  }

  function snippet(text, maxLength = 58) {
    const flat = text.replace(/\s+/g, " ").trim();
    if (flat.length <= maxLength) return flat;
    return `${flat.slice(0, maxLength - 1).trimEnd()}…`;
  }

  function makeFileName() {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const stamp = [
      now.getFullYear(),
      pad(now.getMonth() + 1),
      pad(now.getDate()),
      "-",
      pad(now.getHours()),
      pad(now.getMinutes()),
      pad(now.getSeconds()),
    ].join("");
    return `bangla-voice-${stamp}.mp3`;
  }

  function seededRandom(seed) {
    let value = seed >>> 0;
    return () => {
      value += 0x6d2b79f5;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Decorative bars & waveform                                               */
  /* ------------------------------------------------------------------------ */

  function buildBarsMarkup(count, seed, { minHeight = 16, maxHeight = 96 } = {}) {
    const random = seededRandom(seed);
    const bars = [];

    for (let index = 0; index < count; index += 1) {
      const position = index / Math.max(1, count - 1);
      const envelope = 0.45 + 0.55 * Math.pow(Math.sin(Math.PI * position), 0.6);
      const rhythm =
        0.55 + 0.25 * Math.sin(index * 0.72) + 0.2 * Math.sin(index * 0.27 + 1.3);
      const jitter = 0.72 + random() * 0.55;
      const raw = Math.round((rhythm * envelope * jitter + 0.08) * 100);
      const height = Math.max(minHeight, Math.min(maxHeight, raw));
      bars.push(`<span style="height:${height}%;--i:${index}" aria-hidden="true"></span>`);
    }

    return bars.join("");
  }

  function buildWaveforms() {
    const markup = buildBarsMarkup(WAVE_BAR_COUNT, 4242);
    els.waveBase.innerHTML = markup;
    els.waveFill.innerHTML = markup;

    if (els.showcaseWave) {
      const random = seededRandom(2026);
      const bars = Array.from({ length: SHOWCASE_BAR_COUNT }, (_, index) => {
        const envelope = 0.42 + 0.58 * Math.sin((Math.PI * (index + 0.5)) / SHOWCASE_BAR_COUNT);
        const height = Math.max(16, Math.min(100, Math.round(18 + envelope * (42 + random() * 40))));
        return `<i style="height:${height}%;--i:${index}"></i>`;
      });
      els.showcaseWave.innerHTML = bars.join("");
    }
  }

  function setWaveProgress(progress) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
    const clip = `inset(0 ${((1 - clamped) * 100).toFixed(2)}% 0 0)`;
    els.waveFill.style.clipPath = clip;
    els.waveFill.style.webkitClipPath = clip;
  }

  function setSeekFill(progress) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
    els.seek.style.setProperty("--seek", `${(clamped * 100).toFixed(2)}%`);
  }

  /* ------------------------------------------------------------------------ */
  /* Editor state                                                             */
  /* ------------------------------------------------------------------------ */

  function updateCharCount() {
    const length = els.input.value.length;
    els.charCount.textContent = `${formatCount(length)} / ${formatCount(MAX_CHARS)}`;
    els.charCount.classList.toggle("is-near", length > 0 && length >= MAX_CHARS - 500);
    els.clearBtn.disabled = length === 0;
  }

  function showError(message) {
    els.errorText.textContent = message;
    els.errorBanner.hidden = false;
  }

  function hideError() {
    els.errorBanner.hidden = true;
    els.errorText.textContent = "";
  }

  function shakeEditor() {
    els.editorWrap.classList.remove("is-shaking");
    // Force a reflow so the animation replays on repeated empty submits.
    void els.editorWrap.offsetWidth;
    els.editorWrap.classList.add("is-shaking");
  }

  els.editorWrap.addEventListener("animationend", () => {
    els.editorWrap.classList.remove("is-shaking");
  });

  function handleInput() {
    if (els.input.value.length > MAX_CHARS) {
      els.input.value = els.input.value.slice(0, MAX_CHARS);
    }
    updateCharCount();
    if (!els.errorBanner.hidden) hideError();
  }

  function clearEditor() {
    els.input.value = "";
    updateCharCount();
    hideError();
    els.input.focus();
  }

  function insertSample(key) {
    const sample = SAMPLES[key];
    if (!sample) return;

    els.input.value = sample;
    updateCharCount();
    hideError();
    els.input.focus();
    els.input.setSelectionRange(sample.length, sample.length);
    showToast("নমুনা লেখা বসানো হয়েছে।", "info");
  }

  /* ------------------------------------------------------------------------ */
  /* Toast                                                                    */
  /* ------------------------------------------------------------------------ */

  function showToast(message, tone = "success") {
    if (!els.toast) return;
    window.clearTimeout(state.toastTimer);
    els.toast.textContent = message;
    els.toast.classList.toggle("is-error", tone === "error");
    els.toast.classList.add("is-visible");
    state.toastTimer = window.setTimeout(() => {
      els.toast.classList.remove("is-visible");
    }, 2800);
  }

  /* ------------------------------------------------------------------------ */
  /* Audio helpers & player                                                   */
  /* ------------------------------------------------------------------------ */

  function setPreservesPitch(audio) {
    if ("preservesPitch" in audio) audio.preservesPitch = true;
    if ("mozPreservesPitch" in audio) audio.mozPreservesPitch = true;
    if ("webkitPreservesPitch" in audio) audio.webkitPreservesPitch = true;
  }

  function getAudioDuration() {
    const duration = els.audio.duration;
    return Number.isFinite(duration) && duration > 0 ? duration : 0;
  }

  function syncProgress() {
    const duration = getAudioDuration();
    const current = duration > 0 ? Math.min(els.audio.currentTime || 0, duration) : 0;
    const progress = duration > 0 ? current / duration : 0;
    const percent = progress * 100;

    els.seek.value = percent.toFixed(2);
    setSeekFill(progress);
    setWaveProgress(progress);
    els.currentTime.textContent = formatTime(current);
    if (duration > 0) els.duration.textContent = formatTime(duration);
    els.seek.setAttribute(
      "aria-valuetext",
      `${formatTime(current)} / ${formatTime(duration)}`,
    );
  }

  function applyPlaybackRate(rate) {
    const nextRate = SPEED_PRESETS.includes(rate) ? rate : 1;
    state.rate = nextRate;
    els.audio.playbackRate = nextRate;
    setPreservesPitch(els.audio);

    for (const button of els.speedBtns) {
      const active = Number(button.dataset.rate) === nextRate;
      button.setAttribute("aria-pressed", String(active));
    }
  }

  async function togglePlayback() {
    if (!state.hasAudio) return;

    if (els.audio.paused) {
      try {
        if (els.audio.ended) els.audio.currentTime = 0;
        els.audio.playbackRate = state.rate;
        setPreservesPitch(els.audio);
        await els.audio.play();
      } catch {
        els.player.classList.remove("is-playing");
        els.playBtn.setAttribute("aria-label", "ভয়েস শুনুন");
        els.playerStatus.textContent = "অডিও চালু করা যায়নি। আবার চেষ্টা করুন।";
        showToast("অডিও চালু করা যায়নি", "error");
      }
    } else {
      els.audio.pause();
    }
  }

  function resetPlayerForNewAudio() {
    els.player.classList.remove("is-playing");
    els.playBtn.setAttribute("aria-label", "ভয়েস শুনুন");
    els.seek.value = "0";
    els.currentTime.textContent = "০:০০";
    els.duration.textContent = "০:০০";
    setSeekFill(0);
    setWaveProgress(0);
    els.seek.setAttribute("aria-valuetext", "০:০০ / ০:০০");
  }

  async function loadAudioBlob(blob, text) {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);

    const objectUrl = URL.createObjectURL(blob);
    state.objectUrl = objectUrl;
    state.hasAudio = true;
    state.fileName = makeFileName();

    els.audio.pause();
    els.audio.src = objectUrl;
    els.audio.load();
    applyPlaybackRate(state.rate);

    resetPlayerForNewAudio();
    els.player.dataset.state = "ready";
    els.trackTitle.textContent = snippet(text);
    els.trackTitle.title = text;

    els.downloadBtn.href = objectUrl;
    els.downloadBtn.download = state.fileName;
    els.downloadBtn.classList.remove("is-disabled");
    els.downloadBtn.removeAttribute("aria-disabled");
    els.downloadBtn.tabIndex = 0;

    els.playBtn.disabled = false;
    els.seek.disabled = false;
    els.playerStatus.textContent = "ভয়েস প্রস্তুত। শুনতে প্লে বাটনে চাপুন।";

    try {
      await els.audio.play();
    } catch {
      // Autoplay blocked or interrupted: leave the player ready for a manual play.
      els.player.classList.remove("is-playing");
      els.playBtn.setAttribute("aria-label", "ভয়েস শুনুন");
      els.playerStatus.textContent = "ভয়েস প্রস্তুত — শুনতে প্লে বাটনে চাপুন।";
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Generate speech                                                          */
  /* ------------------------------------------------------------------------ */

  function setGenerating(isGenerating) {
    state.isGenerating = isGenerating;
    els.generateBtn.disabled = isGenerating;
    els.generateBtn.classList.toggle("is-loading", isGenerating);
    els.generateBtn.setAttribute("aria-busy", String(isGenerating));
    els.player.setAttribute("aria-busy", String(isGenerating));
    els.generateLabel.textContent = isGenerating ? "ভয়েস তৈরি হচ্ছে…" : "ভয়েস তৈরি করুন";
  }

  async function generateVoice() {
    if (state.isGenerating) return;

    const text = els.input.value.trim();

    if (!text) {
      showError("প্রথমে কিছু বাংলা লেখা টাইপ করুন, তারপর ভয়েস তৈরি করুন।");
      shakeEditor();
      els.input.focus();
      return;
    }

    if (text.length > MAX_CHARS) {
      showError(`একবারে সর্বোচ্চ ${formatCount(MAX_CHARS)} অক্ষর পর্যন্ত ভয়েস তৈরি করা যায়।`);
      return;
    }

    hideError();

    if (!els.audio.paused) els.audio.pause();

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    setGenerating(true);
    els.playerStatus.textContent = state.hasAudio
      ? "নতুন ভয়েস তৈরি হচ্ছে, একটু অপেক্ষা করুন…"
      : "আপনার ভয়েস তৈরি হচ্ছে, একটু অপেক্ষা করুন…";

    try {
      const response = await fetch("/api/tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "audio/mpeg, application/json",
        },
        body: JSON.stringify({ text }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let message = "ভয়েস তৈরি করা যায়নি। একটু পরে আবার চেষ্টা করুন।";
        try {
          const data = await response.json();
          if (data && typeof data.error === "string" && data.error.trim()) {
            message = data.error;
          }
        } catch {
          // The server did not return JSON; keep the generic message.
        }
        throw new Error(message);
      }

      const blob = await response.blob();
      if (!blob.size) {
        throw new Error("ভয়েস ফাইলটি খালি এসেছে। আবার চেষ্টা করুন।");
      }

      await loadAudioBlob(blob, text);
      showToast("ভয়েস তৈরি হয়েছে — এখন শুনতে পারেন!", "success");
    } catch (error) {
      const isTimeout = error?.name === "AbortError" || error?.name === "TimeoutError";
      const message = isTimeout
        ? "ভয়েস তৈরি করতে বেশি সময় লাগছে। একটু পরে আবার চেষ্টা করুন।"
        : error?.message ||
          "ভয়েস তৈরি করা যায়নি। ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।";

      showError(message);
      els.playerStatus.textContent = state.hasAudio
        ? "আগের ভয়েসটি এখনও শোনা যাবে। আবার চেষ্টা করতে পারেন।"
        : "লেখা জমা দিলে এখানে আপনার ভয়েস শোনা যাবে।";
      showToast("ভয়েস তৈরি করা যায়নি", "error");
    } finally {
      window.clearTimeout(timeoutId);
      setGenerating(false);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Event wiring                                                             */
  /* ------------------------------------------------------------------------ */

  els.input.addEventListener("input", handleInput);

  els.input.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      generateVoice();
    }
  });

  els.clearBtn.addEventListener("click", clearEditor);
  els.errorClose.addEventListener("click", hideError);
  els.generateBtn.addEventListener("click", generateVoice);

  for (const button of els.sampleBtns) {
    button.addEventListener("click", () => insertSample(button.dataset.sample));
  }

  els.playBtn.addEventListener("click", togglePlayback);

  for (const button of els.speedBtns) {
    button.addEventListener("click", () => {
      applyPlaybackRate(Number(button.dataset.rate));
    });
  }

  els.seek.addEventListener("input", () => {
    if (!state.hasAudio) return;
    const duration = getAudioDuration();
    if (duration <= 0) return;

    const percent = Math.max(0, Math.min(100, Number(els.seek.value) || 0));
    const progress = percent / 100;
    els.audio.currentTime = progress * duration;

    setSeekFill(progress);
    setWaveProgress(progress);
    els.currentTime.textContent = formatTime(els.audio.currentTime);
    els.seek.setAttribute(
      "aria-valuetext",
      `${formatTime(els.audio.currentTime)} / ${formatTime(duration)}`,
    );
  });

  els.audio.addEventListener("loadedmetadata", syncProgress);
  els.audio.addEventListener("durationchange", () => {
    const duration = getAudioDuration();
    if (duration > 0) {
      els.duration.textContent = formatTime(duration);
      syncProgress();
    }
  });
  els.audio.addEventListener("timeupdate", syncProgress);

  els.audio.addEventListener("play", () => {
    els.player.classList.add("is-playing");
    els.playBtn.setAttribute("aria-label", "ভয়েস থামান");
    els.playerStatus.textContent = "ভয়েস বাজছে…";
  });

  els.audio.addEventListener("pause", () => {
    els.player.classList.remove("is-playing");
    if (!els.audio.ended) {
      els.playBtn.setAttribute("aria-label", "ভয়েস শুনুন");
      if (state.hasAudio) {
        els.playerStatus.textContent = "বিরতি দেওয়া হয়েছে। আবার শুনতে প্লে চাপুন।";
      }
    }
  });

  els.audio.addEventListener("ended", () => {
    const duration = getAudioDuration();
    els.player.classList.remove("is-playing");
    els.playBtn.setAttribute("aria-label", "আবার শুনুন");
    els.playerStatus.textContent = "শোনা শেষ। আবার শুনতে প্লে চাপুন।";

    if (duration > 0) {
      els.seek.value = "100";
      setSeekFill(1);
      setWaveProgress(1);
      els.currentTime.textContent = formatTime(duration);
      els.seek.setAttribute("aria-valuetext", `${formatTime(duration)} / ${formatTime(duration)}`);
    }
  });

  els.audio.addEventListener("error", () => {
    if (!state.hasAudio || !els.audio.currentSrc) return;
    els.player.classList.remove("is-playing");
    els.playBtn.setAttribute("aria-label", "ভয়েস শুনুন");
    els.playerStatus.textContent = "অডিও চালানো যাচ্ছে না। অনুগ্রহ করে আবার তৈরি করুন।";
    showError("অডিও ফাইলটি চালানো যায়নি। অনুগ্রহ করে আবার ভয়েস তৈরি করুন।");
  });

  window.addEventListener("beforeunload", () => {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  });

  /* ------------------------------------------------------------------------ */
  /* Init                                                                     */
  /* ------------------------------------------------------------------------ */

  function init() {
    buildWaveforms();
    applyPlaybackRate(1);
    resetPlayerForNewAudio();
    updateCharCount();
    hideError();
  }

  init();
})();
