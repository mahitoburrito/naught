import { describe, expect, it } from "vitest";
import { extractAnnouncedPreviewUrls } from "../src/utils/localPreview";

describe("which addresses open the browser on their own", () => {
  it("opens the page a dev server announces", () => {
    expect(extractAnnouncedPreviewUrls("  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose")).toEqual(["http://localhost:5173/"]);
    expect(extractAnnouncedPreviewUrls("Server running at http://127.0.0.1:8080/app")).toEqual(["http://127.0.0.1:8080/app"]);
    expect(extractAnnouncedPreviewUrls("The site is live at localhost:3000. Open it to check the header.")).toEqual(["http://localhost:3000/"]);
    expect(extractAnnouncedPreviewUrls("ready - started server on 0.0.0.0:3000, url: http://localhost:3000")).toEqual(["http://localhost:3000/"]);
  });

  it("never opens an address from a command, an API call or a data file", () => {
    for (const line of [
      '$ curl -s -m 8 "http://127.0.0.1:7391/api/sessions/session-1/command-view" | python3 -c',
      "⏺ Bash(curl http://localhost:3000/health)",
      "I checked http://localhost:7391/api/state and it returned two nodes.",
      "GET http://localhost:4000/users 200 in 12ms",
      "Listening: metrics available at http://localhost:9090/metrics",
      "Open http://localhost:3000/data.json to view the raw export",
      "wget http://localhost:8000/ ready",
    ]) expect(extractAnnouncedPreviewUrls(line), line).toEqual([]);
  });

  it("keeps each address once, in the order announced", () => {
    expect(extractAnnouncedPreviewUrls("Local: http://localhost:5173/\nPreview ready at http://localhost:4173/\nLocal: http://localhost:5173/"))
      .toEqual(["http://localhost:5173/", "http://localhost:4173/"]);
  });
});
