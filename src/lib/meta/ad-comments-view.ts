// View model for the "Kommentare unter deinen Anzeigen" panel. No runtime
// imports besides the pure classifier, so the page and tests can share it.
import {
  AD_COMMENT_CATEGORIES,
  AD_COMMENT_CATEGORY_LABELS,
  type AdCommentCategory,
} from "./ad-comment-classify";

export type MetaAdCommentView = {
  id: string;
  surface: "facebook" | "instagram";
  authorName: string | null;
  message: string;
  createdAt: string | null;
  category: AdCommentCategory;
  categoryLabel: string;
  reason: string | null;
  needsAttention: boolean;
  acknowledged: boolean;
  isHidden: boolean;
  url: string | null;
};

export type MetaAdCommentSyncView = {
  status: "ok" | "missing_permission" | "error" | "no_ads" | "never";
  instagramStatus: "ok" | "missing_permission" | "error" | "not_checked";
  detail: string | null;
  lastRunAt: string | null;
  postsChecked: number;
  commentsSeen: number;
  /** Meta's answer per platform, in words (also when reading failed). */
  facebookResult: string | null;
  facebookErrorCode: number | null;
  instagramResult: string | null;
  instagramErrorCode: number | null;
  /** null = no comments yet to tell; false = Meta returned comments without names. */
  authorNamesVisible: boolean | null;
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function postUrl(surface: string, objectId: string | null): string | null {
  if (!objectId) return null;
  if (surface === "facebook" && /^\d{1,32}_\d{1,32}$/.test(objectId)) {
    const [pageId, postId] = objectId.split("_");
    return `https://www.facebook.com/${pageId}/posts/${postId}`;
  }
  return null;
}

function safeHttps(value: unknown): string | null {
  const text = str(value);
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function toMetaAdCommentView(row: Record<string, unknown>): MetaAdCommentView | null {
  const id = str(row.id);
  const surface = row.surface === "instagram" ? "instagram" : row.surface === "facebook" ? "facebook" : null;
  const category = (AD_COMMENT_CATEGORIES as readonly string[]).includes(String(row.category))
    ? (row.category as AdCommentCategory)
    : null;
  if (!id || !surface || !category) return null;
  return {
    id,
    surface,
    authorName: str(row.author_name),
    message: typeof row.message === "string" ? row.message : "",
    createdAt: str(row.comment_created_at),
    category,
    categoryLabel: AD_COMMENT_CATEGORY_LABELS[category],
    reason: str(row.category_reason),
    needsAttention: row.needs_attention === true,
    acknowledged: Boolean(str(row.acknowledged_at)),
    isHidden: row.is_hidden === true,
    url: safeHttps(row.permalink_url) ?? postUrl(surface, str(row.object_id)),
  };
}

export function toMetaAdCommentSyncView(row: Record<string, unknown> | null): MetaAdCommentSyncView {
  if (!row) {
    return {
      status: "never",
      instagramStatus: "not_checked",
      detail: null,
      lastRunAt: null,
      postsChecked: 0,
      commentsSeen: 0,
      facebookResult: null,
      facebookErrorCode: null,
      instagramResult: null,
      instagramErrorCode: null,
      authorNamesVisible: null,
    };
  }
  const statuses = ["ok", "missing_permission", "error", "no_ads"] as const;
  const igStatuses = ["ok", "missing_permission", "error", "not_checked"] as const;
  const status = statuses.find((value) => value === row.status) ?? "error";
  const instagramStatus = igStatuses.find((value) => value === row.instagram_status) ?? "not_checked";
  return {
    status,
    instagramStatus,
    detail: str(row.detail),
    lastRunAt: str(row.last_run_at),
    postsChecked: typeof row.posts_checked === "number" ? row.posts_checked : 0,
    commentsSeen: typeof row.comments_seen === "number" ? row.comments_seen : 0,
    facebookResult: str(row.facebook_result),
    facebookErrorCode: typeof row.facebook_error_code === "number" ? row.facebook_error_code : null,
    instagramResult: str(row.instagram_result),
    instagramErrorCode: typeof row.instagram_error_code === "number" ? row.instagram_error_code : null,
    authorNamesVisible: typeof row.author_names_visible === "boolean" ? row.author_names_visible : null,
  };
}
