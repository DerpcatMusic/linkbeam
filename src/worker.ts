import { handle } from "@astrojs/cloudflare/handler";
import { scrubExpiredCapiLogPii } from "@lib/capi-log";
import { retryFailedCapiEvents } from "@lib/capi-retry";
import {
  deleteExpiredMetaEventClaims,
  processConversionDlqBatch,
  processConversionQueueBatch,
  type ConversionQueueMessage
} from "@lib/tracking";
import type { RuntimeEnv } from "@lib/runtime";
import { deleteExpiredSubscribers } from "@lib/subscriber-privacy";

export default {
  async fetch(request: Request, env: RuntimeEnv, ctx: ExecutionContext): Promise<Response> {
    return handle(request, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: RuntimeEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      Promise.all([
        retryFailedCapiEvents(env),
        deleteExpiredSubscribers(env),
        deleteExpiredMetaEventClaims(env),
        scrubExpiredCapiLogPii(env)
      ]).then(() => undefined)
    );
  },
  async queue(batch: MessageBatch<ConversionQueueMessage>, env: RuntimeEnv): Promise<void> {
    if (batch.queue.endsWith("-dlq")) {
      await processConversionDlqBatch(batch, env);
      return;
    }
    await processConversionQueueBatch(batch, env);
  }
} satisfies ExportedHandler<RuntimeEnv, ConversionQueueMessage>;
