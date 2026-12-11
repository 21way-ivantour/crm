CREATE INDEX "attachments_message_idx" ON "attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "client_merges_primary_idx" ON "client_merges" USING btree ("primary_client_id");--> statement-breakpoint
CREATE INDEX "client_merges_merged_idx" ON "client_merges" USING btree ("merged_client_id");--> statement-breakpoint
CREATE INDEX "deals_created_idx" ON "deals" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "outbound_status_idx" ON "outbound_messages" USING btree ("status");--> statement-breakpoint
CREATE INDEX "tasks_client_idx" ON "tasks" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "tasks_deal_idx" ON "tasks" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX "touchpoints_deal_idx" ON "touchpoints" USING btree ("deal_id");