ALTER TABLE "client_documents" ADD COLUMN "source_attachment_id" uuid;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "reply_to_external_id" text;--> statement-breakpoint
CREATE INDEX "client_documents_source_idx" ON "client_documents" USING btree ("source_attachment_id");