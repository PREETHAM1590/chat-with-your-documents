import { MOCK_BANNER_TEXT } from '@rag/shared';

export function MockBanner({ provider }: { provider: string | null }) {
  if (provider !== 'mock') return null;
  return (
    <div role="note" className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-sm text-amber-900">
      {MOCK_BANNER_TEXT}
    </div>
  );
}
