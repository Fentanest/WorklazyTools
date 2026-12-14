export interface RouteLastModified {
  /** Whole Unix seconds of the commit that last changed the page's own source. */
  epochSec: number;
  /** `YYYY-MM-DD` in UTC. */
  isoDate: string;
  /** UTC RFC 2822 string, as used by RSS `pubDate`. */
  rfc2822: string;
}

export declare const TOOL_GUIDE_KEYS: Record<string, string>;

export declare function resolveRouteLastModifiedMap(sourceRoot: string): Map<string, RouteLastModified>;

export declare function computeRouteIsoDateMap(sourceRoot: string): Record<string, string>;

export declare function routeSourceFiles(languages?: string[]): string[];
