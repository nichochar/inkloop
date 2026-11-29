import { dropboxFolderSink } from "./dropbox-folder.ts";
import { githubDispatchSink } from "./github-dispatch.ts";
import { githubPrCommentSink } from "./github-pr-comment.ts";
import { notionSink } from "./notion.ts";
import type { Sink } from "./types.ts";
import { webhookSink } from "./webhook.ts";

/** Sink types by `type` in `INKLOOP_CONFIG.sinks`. Add a sink: one file, one line here. */
export const SINKS: Record<string, Sink> = {
  [webhookSink.type]: webhookSink,
  [githubPrCommentSink.type]: githubPrCommentSink,
  [githubDispatchSink.type]: githubDispatchSink,
  [dropboxFolderSink.type]: dropboxFolderSink,
  [notionSink.type]: notionSink,
};
