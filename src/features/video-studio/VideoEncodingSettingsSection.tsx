import { Volume2 } from "lucide-react";

import { SegmentedControl, ToggleRow } from "../../components/ui";
import { UtilityField, UtilityInput, UtilitySelect } from "../../components/UtilitySurface";
import type { AppLanguage } from "../../i18n/languages";
import { featureMessage } from "../../i18n/featureMessages";
import type {
  VideoAspect,
  VideoAudioBitrate,
  VideoAudioMode,
  VideoAudioSampleRate,
  VideoBitrate,
  VideoCodec,
  VideoResolution,
  VideoRotation,
} from "./types";
import { isIntegerInRange, isNumberInRange } from "./videoStudioHelpers";

export function EncodingSettings({ container, codec, resolution, aspect, crf, rotation, flipHorizontal, bitrate, customBitrate, onCodec, onResolution, onAspect, onCrf, onRotation, onFlipHorizontal, onBitrate, onCustomBitrate, language }: {
  container: "mp4" | "mkv" | "webm";
  codec: VideoCodec;
  resolution: VideoResolution;
  aspect: VideoAspect;
  crf: number;
  rotation: VideoRotation;
  flipHorizontal: boolean;
  bitrate: VideoBitrate;
  customBitrate: string;
  onCodec: (value: VideoCodec) => void;
  onResolution: (value: VideoResolution) => void;
  onAspect: (value: VideoAspect) => void;
  onCrf: (value: number) => void;
  onRotation: (value: VideoRotation) => void;
  onFlipHorizontal: (value: boolean) => void;
  onBitrate: (value: VideoBitrate) => void;
  onCustomBitrate: (value: string) => void;
  language: AppLanguage;
}) {
  const passthrough = bitrate === "copy";
  const crfMode = bitrate === "0" || codec === "vp9";
  const hevcDisabled = container === "webm" || container === "mkv" || bitrate === "0";
  return (
    <div className="grid grid-cols-3 gap-2.5 max-[820px]:grid-cols-2 max-[620px]:grid-cols-1" data-testid="video-encoding-settings">
      <UtilityField className="video-bitrate-control"><span>{featureMessage(language, "video.messages.VideoStudioPage.videoProcessingSizeTarget")}</span><UtilitySelect value={bitrate} onChange={(event) => onBitrate(event.target.value as VideoBitrate)}><option value="copy">{featureMessage(language, "video.messages.VideoStudioPage.copySourcePassthrough")}</option><option value="smart-standard">{featureMessage(language, "video.messages.VideoStudioPage.smartStandardRecommendedGpu")}</option><option value="smart-high">{featureMessage(language, "video.messages.VideoStudioPage.smartHighQualityGpu")}</option><option value="smart-compact">{featureMessage(language, "video.messages.VideoStudioPage.smartCompactSizeGpu")}</option><option value="2M">2 Mbps</option><option value="5M">5 Mbps</option><option value="8M">8 Mbps</option><option value="custom">{featureMessage(language, "video.messages.VideoStudioPage.custom")}</option><option value="0">{featureMessage(language, "video.messages.VideoStudioPage.qualityBasedSizeCrf")}</option></UtilitySelect></UtilityField>
      <UtilityField><span>{featureMessage(language, "video.messages.VideoStudioPage.videoCodec")}</span><UtilitySelect value={codec} disabled={passthrough} onChange={(event) => onCodec(event.target.value as VideoCodec)}><option value="h264" disabled={container === "webm"}>H.264</option><option value="hevc" disabled={hevcDisabled}>HEVC · {featureMessage(language, "video.messages.VideoStudioPage.whenSupported")}</option><option value="vp9">VP9</option></UtilitySelect></UtilityField>
      <UtilityField><span>{featureMessage(language, "video.messages.VideoStudioPage.resizeAllVideos")}</span><UtilitySelect value={resolution} disabled={passthrough} onChange={(event) => onResolution(event.target.value as VideoResolution)}><option value="source">{featureMessage(language, "video.messages.VideoStudioPage.keepSource")}</option><option value="1080">1080p</option><option value="720">720p</option><option value="480">480p</option></UtilitySelect></UtilityField>
      <UtilityField><span>{featureMessage(language, "video.messages.VideoStudioPage.aspectRatio")}</span><UtilitySelect value={aspect} disabled={passthrough} onChange={(event) => onAspect(event.target.value as VideoAspect)}><option value="source">{featureMessage(language, "video.messages.VideoStudioPage.keepSourceRatio")}</option><option value="9:16">9:16 {featureMessage(language, "video.messages.VideoStudioPage.portrait")}</option><option value="1:1">1:1 {featureMessage(language, "video.messages.VideoStudioPage.square")}</option><option value="16:9">16:9 {featureMessage(language, "video.messages.VideoStudioPage.landscape")}</option></UtilitySelect></UtilityField>
      <UtilityField><span>{featureMessage(language, "video.messages.VideoStudioPage.rotation")}</span><UtilitySelect value={rotation} disabled={passthrough} onChange={(event) => onRotation(Number(event.target.value) as VideoRotation)}><option value={0}>{featureMessage(language, "video.messages.VideoStudioPage.noRotation")}</option><option value={90}>90°</option><option value={180}>180°</option><option value={270}>270°</option></UtilitySelect></UtilityField>
      <ToggleRow label={featureMessage(language, "video.messages.VideoStudioPage.flipHorizontally")} checked={flipHorizontal} onChange={onFlipHorizontal} disabled={passthrough} />
      {bitrate === "custom" && <UnitNumberField label={featureMessage(language, "video.messages.VideoStudioPage.customVideoBitrate")} unit="Mbps" value={customBitrate} min={0.1} max={200} step={0.1} inputMode="decimal" valid={isNumberInRange(customBitrate, 0.1, 200)} help="0.1~200 Mbps" onChange={onCustomBitrate} />}
      <label className="col-span-2 flex min-w-0 flex-col gap-1.5 rounded-xl bg-muted p-3 text-[13px] font-bold text-muted-foreground max-[620px]:col-auto"><span className="flex justify-between">{featureMessage(language, "video.messages.VideoStudioPage.qualityCrf")} <b className="text-foreground">{crf}</b></span><input className="w-full [accent-color:var(--color-pink-600)] disabled:cursor-not-allowed disabled:opacity-50" type="range" min={18} max={32} value={crf} disabled={!crfMode} onChange={(event) => onCrf(Number(event.target.value))} /><small className="text-xs font-medium leading-snug">{crfMode ? featureMessage(language, "video.messages.VideoStudioPage.lowerValuesAreSharperAndProduceLargerFiles") : featureMessage(language, "video.messages.VideoStudioPage.targetBitrateModeUsesTheSelectedBitrateInstead")}</small></label>
    </div>
  );
}

export function AudioTrackSettings(props: {
  container: "mp4" | "mkv" | "webm";
  mode: VideoAudioMode;
  bitrate: VideoAudioBitrate;
  customBitrate: string;
  sampleRate: VideoAudioSampleRate;
  customSampleRate: string;
  onMode: (value: VideoAudioMode) => void;
  onBitrate: (value: VideoAudioBitrate) => void;
  onCustomBitrate: (value: string) => void;
  onSampleRate: (value: VideoAudioSampleRate) => void;
  onCustomSampleRate: (value: string) => void;
  language: AppLanguage;
}) {
  return (
    <div className="video-audio-settings my-[13px] rounded-[14px] border border-border bg-muted/60 p-3">
      <div className="video-audio-settings-heading mb-2.5 flex items-start gap-2 text-pink-700 dark:text-pink-300"><Volume2 size={17} /><span className="flex flex-col"><strong className="text-sm text-foreground">{featureMessage(props.language, "video.messages.VideoStudioPage.videoAudio")}</strong><small className="mt-[3px] text-[13px] leading-relaxed text-muted-foreground">{featureMessage(props.language, "video.messages.VideoStudioPage.onlyTheFirstAudioTrackIsProcessed")}</small></span></div>
      <SegmentedControl
        value={props.mode}
        options={[
          { value: "copy", label: featureMessage(props.language, "video.messages.VideoStudioPage.copyAudio") },
          { value: "remove", label: featureMessage(props.language, "video.messages.VideoStudioPage.removeAudio") },
          { value: "encode", label: featureMessage(props.language, "video.messages.VideoStudioPage.convertAudio") },
        ]}
        onChange={props.onMode}
        label={featureMessage(props.language, "video.messages.VideoStudioPage.videoAudioMode")}
      />
      {props.mode === "encode" && <AudioEncodingFields {...props} codec={props.container === "webm" ? "opus" : "aac"} />}
    </div>
  );
}

export function AudioEncodingFields({ bitrate, customBitrate, sampleRate, customSampleRate, onBitrate, onCustomBitrate, onSampleRate, onCustomSampleRate, codec, language }: {
  bitrate: VideoAudioBitrate;
  customBitrate: string;
  sampleRate: VideoAudioSampleRate;
  customSampleRate: string;
  onBitrate: (value: VideoAudioBitrate) => void;
  onCustomBitrate: (value: string) => void;
  onSampleRate: (value: VideoAudioSampleRate) => void;
  onCustomSampleRate: (value: string) => void;
  codec: "aac" | "mp3" | "opus";
  language: AppLanguage;
}) {
  const maximumSampleRate = codec === "aac" ? 96_000 : 48_000;
  return (
    <div className="mt-[11px] grid grid-cols-2 gap-3 max-[620px]:grid-cols-1" data-testid="video-audio-encoding-fields">
      <UtilityField><span>{featureMessage(language, "video.messages.VideoStudioPage.audioQualitySizeBitrate")}</span><UtilitySelect value={bitrate} onChange={(event) => onBitrate(event.target.value as VideoAudioBitrate)}><option value="128k">128 kbps</option><option value="192k">192 kbps · {featureMessage(language, "video.messages.VideoStudioPage.recommended")}</option><option value="256k">256 kbps</option><option value="320k">320 kbps</option><option value="custom">{featureMessage(language, "video.messages.VideoStudioPage.custom")}</option></UtilitySelect></UtilityField>
      {bitrate === "custom" && <UnitNumberField label={featureMessage(language, "video.messages.VideoStudioPage.customAudioBitrate")} unit="kbps" value={customBitrate} min={32} max={512} step={1} inputMode="numeric" valid={isIntegerInRange(customBitrate, 32, 512)} help="32~512 kbps" onChange={onCustomBitrate} />}
      <UtilityField><span>{featureMessage(language, "video.messages.VideoStudioPage.audioSampleRate")}</span><UtilitySelect value={sampleRate} onChange={(event) => onSampleRate(event.target.value as VideoAudioSampleRate)}><option value="source">{featureMessage(language, "video.messages.VideoStudioPage.keepSource2")}</option>{codec !== "opus" && <option value="44100">44,100 Hz</option>}<option value="48000">48,000 Hz · {featureMessage(language, "video.messages.VideoStudioPage.recommended")}</option><option value="custom">{featureMessage(language, "video.messages.VideoStudioPage.custom")}</option></UtilitySelect></UtilityField>
      {sampleRate === "custom" && <UnitNumberField label={featureMessage(language, "video.messages.VideoStudioPage.customSampleRate")} inputAriaLabel={featureMessage(language, "video.messages.VideoStudioPage.customSampleRate2")} unit="Hz" value={customSampleRate} min={8000} max={maximumSampleRate} step={100} inputMode="numeric" valid={isIntegerInRange(customSampleRate, 8_000, maximumSampleRate)} help={`8,000~${maximumSampleRate.toLocaleString()} Hz${codec === "opus" ? featureMessage(language, "video.messages.VideoStudioPage.snappedToAnOpusSupportedRate") : ""}`} onChange={onCustomSampleRate} />}
    </div>
  );
}

export function UnitNumberField({ label, inputAriaLabel = label, unit, value, min, max, step, inputMode, valid, help, onChange }: {
  label: string;
  inputAriaLabel?: string;
  unit: string;
  value: string;
  min: number;
  max: number;
  step: number;
  inputMode: "decimal" | "numeric";
  valid: boolean;
  help: string;
  onChange: (value: string) => void;
}) {
  return (
    <UtilityField aria-invalid={!valid}>
      <span>{label}</span>
      <span aria-invalid={!valid} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center overflow-hidden rounded-xl border border-input bg-background focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/20">
        <UtilityInput className="rounded-none border-0 bg-transparent shadow-none focus-visible:border-0 focus-visible:ring-0" aria-label={inputAriaLabel} type="number" min={min} max={max} step={step} inputMode={inputMode} value={value} onChange={(event) => onChange(event.target.value)} />
        <b className="border-l border-border px-2.5 text-[13px] text-muted-foreground">{unit}</b>
      </span>
      <small className={valid ? "text-xs font-medium leading-snug text-muted-foreground" : "text-xs font-medium leading-snug text-destructive"}>{help}</small>
    </UtilityField>
  );
}
