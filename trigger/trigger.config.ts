import { defineConfig } from "@trigger.dev/sdk";

export default defineConfig({
  // Replace after creating the project in the trigger.dev dashboard:
  // Dashboard → Project settings → Project ref (starts with "proj_").
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_REPLACE_ME",
  dirs: ["./src/tasks"],
  // Scrape + PR tasks are I/O bound; 30 minutes is generous headroom.
  maxDuration: 1800,
  retries: {
    enabledInDev: false,
    default: {
      maxAttempts: 2,
      minTimeoutInMs: 10_000,
      maxTimeoutInMs: 60_000,
      factor: 2,
    },
  },
});
