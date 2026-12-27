import {
  Archive,
  Download,
  Film,
  FolderDown,
  Gauge,
  Music2,
  Trash2,
  Waves,
} from "lucide-react";

import { PostActionRetentionBar } from "../../components/PostActionRetentionBar";
import { UtilityNotice, UtilitySectionCard } from "../../components/UtilitySurface";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { formatBytes } from "../../components/ui";
import type { AppLanguage } from "../../i18n/languages";
import { featureMessage } from "../../i18n/featureMessages";
import { isAudioOutput, type DownloadableVideoOutput, type VideoRouteNotice } from "./videoStudioHelpers";

export function VideoResultsSection({
  language,
  videoOutputs,
  downloadGuidanceLabel,
  downloadGuidance,
  running,
  handoffAvailable,
  directorySaveAvailable,
  routeNotices,
  onOpenInAudioStudio,
  onDownloadAll,
  onSaveToFolder,
  onCreateZip,
  onClearResults,
}: {
  language: AppLanguage;
  videoOutputs: DownloadableVideoOutput[];
  downloadGuidanceLabel: string;
  downloadGuidance: string;
  running: boolean;
  handoffAvailable: boolean;
  directorySaveAvailable: boolean;
  routeNotices: VideoRouteNotice[];
  onOpenInAudioStudio: (output: DownloadableVideoOutput) => void;
  onDownloadAll: () => void;
  onSaveToFolder: () => void;
  onCreateZip: () => void;
  onClearResults: () => void;
}) {
  if (!videoOutputs.length) return null;
  return (
    <UtilitySectionCard
      className="video-results-card border-pink-600/20"
      title={featureMessage(language, "video.messages.VideoStudioPage.completedResults", { p0: videoOutputs.length })}
      description={featureMessage(language, "video.messages.VideoStudioPage.eachFileAppearsAsSoonAsItFinishes")}
    >
      <div className="video-result-list flex flex-col gap-2" aria-live="polite">
        {videoOutputs.map((output, index) => (
          <Card as="article" className="video-result-item min-h-[58px] flex-row items-center justify-between gap-3 overflow-visible rounded-xl border border-border bg-muted/60 p-2.5 shadow-none ring-0 max-[620px]:flex-col max-[620px]:items-stretch" key={output.id}>
            <span className="flex min-w-0 items-center gap-2.5 text-pink-700 dark:text-pink-300">{isAudioOutput(output) ? <Music2 size={18} /> : <Film size={18} />}<span className="flex min-w-0 flex-col"><strong className="overflow-hidden text-ellipsis whitespace-nowrap text-sm text-foreground">{output.fileName}</strong><small className="mt-[3px] text-[13px] text-muted-foreground">{formatBytes(output.blob.size)} · {featureMessage(language, "video.messages.VideoStudioPage.result")} {index + 1}</small></span></span>
            <div className="video-result-item-actions flex shrink-0 flex-wrap justify-end gap-[7px] max-[620px]:grid max-[620px]:grid-cols-1">
              <Button render={<a href={output.url} download={output.fileName} data-testid="video-result-download" />} className="min-h-[37px] bg-pink-700 text-white shadow-md shadow-pink-700/20 hover:bg-pink-800 focus-visible:ring-pink-700/30 max-[620px]:w-full"><Download size={16} /> {featureMessage(language, "video.messages.VideoStudioPage.download")}</Button>
              {isAudioOutput(output) && <Button type="button" variant="secondary" className="audio-handoff-button min-h-[37px] px-3 text-primary max-[620px]:w-full" disabled={!handoffAvailable} onClick={() => onOpenInAudioStudio(output)}><Waves size={16} /> {featureMessage(language, "video.messages.VideoStudioPage.continueInAudioStudio")}</Button>}
            </div>
          </Card>
        ))}
      </div>
      <div className="video-result-actions mt-3 flex flex-wrap gap-2 max-[620px]:grid max-[620px]:grid-cols-1" data-testid="video-result-actions">
        <Button type="button" variant="secondary" className="min-h-[39px] max-[620px]:w-full" disabled={running} onClick={onDownloadAll}><Download size={17} /> {featureMessage(language, "video.messages.VideoStudioPage.downloadAllIndividually")}</Button>
        {directorySaveAvailable && <Button type="button" variant="secondary" className="min-h-[39px] max-[620px]:w-full" disabled={running} onClick={onSaveToFolder}><FolderDown size={17} /> {featureMessage(language, "video.messages.VideoStudioPage.saveToFolder")}</Button>}
        {videoOutputs.length > 1 && <Button type="button" variant="secondary" className="min-h-[39px] max-[620px]:w-full" disabled={running} onClick={onCreateZip}><Archive size={17} /> {featureMessage(language, "video.messages.VideoStudioPage.createZip")}</Button>}
        <Button type="button" variant="destructive" className="ml-auto min-h-[39px] max-[620px]:ml-0 max-[620px]:w-full" disabled={running} onClick={onClearResults}><Trash2 size={17} /> {featureMessage(language, "video.messages.VideoStudioPage.clearResults")}</Button>
      </div>
      <UtilityNotice kind="warning" className="video-download-guidance mt-[11px]">
        <span><strong>{downloadGuidanceLabel}</strong>{downloadGuidance}</span>
      </UtilityNotice>
      {routeNotices.map((notice) => <UtilityNotice kind="warning" className="video-route-result-guidance mt-[13px]" key={`result:${notice.jobKey}:${notice.message}`} icon={<Gauge size={18} />}><span><strong>{notice.jobName}</strong> {notice.message}</span></UtilityNotice>)}
      <PostActionRetentionBar toolId="video-studio" completedKey={videoOutputs[0]?.id} omitReceivers={["audio-studio"]} />
    </UtilitySectionCard>
  );
}
