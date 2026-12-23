// Shared by the browser catalog/router and Node static/vendor generators.
// Static rollback: WORKLAZY_VIDEO_STUDIO=off npm run build.
export const VIDEO_STUDIO_PUBLIC = typeof __VIDEO_STUDIO_PUBLIC__ !== 'undefined'
  ? __VIDEO_STUDIO_PUBLIC__ : !(typeof process !== 'undefined' && process.env.WORKLAZY_VIDEO_STUDIO === 'off');

// Static rollback: WORKLAZY_COMPARISON_PORT=off npm run build.
// Closes only the tools the comparison port added. Document, Excel and PDF comparison existed
// before the port and keep their single engine, so switching the port off never removes them.
export const COMPARISON_TOOL_IDS=Object.freeze(['text-compare','image-compare','folder-compare']);
export const COMPARISON_PORT_PUBLIC=typeof __COMPARISON_PORT_PUBLIC__!=='undefined'
  ? __COMPARISON_PORT_PUBLIC__ : !(typeof process!=='undefined'&&process.env.WORKLAZY_COMPARISON_PORT==='off');
export function isComparisonToolPublished(id,enabled=COMPARISON_PORT_PUBLIC){return enabled||!COMPARISON_TOOL_IDS.includes(id);}
export function comparisonToolForPath(pathname){
 const parts=pathname.split('/').filter(Boolean);if(parts[0]==='ko'||parts[0]==='en')parts.shift();if(parts[0]==='tools')parts.shift();
 const id=['word-compare','hwp-compare'].includes(parts[0])?'document-compare':parts[0];return COMPARISON_TOOL_IDS.includes(id)?id:null;
}
export function isComparisonPathPublished(pathname,enabled=COMPARISON_PORT_PUBLIC){const id=comparisonToolForPath(pathname);return id===null||isComparisonToolPublished(id,enabled);}

// Build-time editor rollback. Both implementations remain available for one release cycle.
const configuredImageEditor = typeof __IMAGE_EDITOR_ENGINE__ !== "undefined"
  ? __IMAGE_EDITOR_ENGINE__ : (typeof process !== "undefined" ? process.env.IMAGE_EDITOR_ENGINE : undefined);
if (configuredImageEditor && !["legacy", "library"].includes(configuredImageEditor)) {
  throw new Error("IMAGE_EDITOR_ENGINE must be legacy or library");
}
export const IMAGE_EDITOR_ENGINE = configuredImageEditor || "library";
