/** File connection state, not proof that every copy has received every edit. */
export const fileSyncLabels: Record<string, string> = {
  connected: "Live sync · saved edits go both ways",
  waiting: "Waiting for another copy · sync resumes when it connects",
  partial: "Live sync · offline copies catch up when they reconnect",
  reconnecting: "Reconnecting automatically · your copy stays here",
  disconnected: "Sync stopped · reconnect to send new edits",
  unshared: "Sharing ended · your copy stays here; new changes no longer sync",
  conflict: "Both copies changed · edits kept for review",
  blocked: "Some files need attention · your copy stays here",
};
