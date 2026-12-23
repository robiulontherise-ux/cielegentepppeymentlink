ALTER TABLE public.brands
  ADD COLUMN IF NOT EXISTS brand_unique_code text;

CREATE UNIQUE INDEX IF NOT EXISTS brands_brand_unique_code_unique_idx
  ON public.brands (brand_unique_code)
  WHERE brand_unique_code IS NOT NULL;
