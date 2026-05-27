-- Durable batch conversion jobs for multi-image upload flows.

CREATE TABLE conversion_batches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id TEXT NOT NULL,
  conversion_context TEXT NOT NULL CHECK (conversion_context IN ('one_off', 'book')),
  book_id UUID REFERENCES books(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'partial', 'failed')),
  total_count INT NOT NULL CHECK (total_count BETWEEN 1 AND 10),
  completed_count INT NOT NULL DEFAULT 0 CHECK (completed_count >= 0),
  failed_count INT NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX idx_conversion_batches_user_created
  ON conversion_batches(user_id, created_at DESC);

CREATE INDEX idx_conversion_batches_status
  ON conversion_batches(status);

CREATE TABLE conversion_batch_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  batch_id UUID NOT NULL REFERENCES conversion_batches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  item_index INT NOT NULL CHECK (item_index >= 0),
  original_image_path TEXT NOT NULL,
  saved_conversion_id UUID REFERENCES saved_conversions(id) ON DELETE SET NULL,
  outline_image_path TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  error_message TEXT,
  provider TEXT,
  provider_cost_cents INT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(batch_id, item_index)
);

CREATE INDEX idx_conversion_batch_items_batch_index
  ON conversion_batch_items(batch_id, item_index);

CREATE INDEX idx_conversion_batch_items_status
  ON conversion_batch_items(status);

ALTER TABLE conversion_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversion_batch_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role conversion_batches access"
  ON conversion_batches FOR ALL USING (true) WITH CHECK (true);

CREATE POLICY "Service role conversion_batch_items access"
  ON conversion_batch_items FOR ALL USING (true) WITH CHECK (true);
