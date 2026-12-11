import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CitationDTO, MessageDTO } from '@rag/shared';
import { REFUSAL_TEXT } from '@rag/shared';
import { splitMarkers } from '../lib/markers';
import { MessageView } from '../components/MessageView';
import { CitationPanel } from '../components/CitationPanel';

const cit = (over: Partial<CitationDTO> = {}): CitationDTO => ({
  marker: 1,
  documentId: 'doc-1',
  documentName: 'table-report.pdf',
  versionId: 'ver-1',
  version: 1,
  page: 2,
  snippet: 'EMEA | Q3 | 4.2M',
  superseded: false,
  ...over,
});
const msg = (over: Partial<MessageDTO> = {}): MessageDTO => ({
  id: 'm1',
  role: 'assistant',
  content: 'EMEA revenue was 4.2M [S1].',
  refused: false,
  removedReason: null,
  citations: [cit()],
  createdAt: '2026-12-10T10:00:00Z',
  ...over,
});

describe('splitMarkers', () => {
  it('splits text and marker groups', () => {
    expect(splitMarkers('A [S1]. B [S2, S3] end')).toEqual([
      { kind: 'text', text: 'A ' },
      { kind: 'marker', markers: [1] },
      { kind: 'text', text: '. B ' },
      { kind: 'marker', markers: [2, 3] },
      { kind: 'text', text: ' end' },
    ]);
  });
  it('returns plain text unchanged', () => {
    expect(splitMarkers('nothing here')).toEqual([{ kind: 'text', text: 'nothing here' }]);
  });
});

describe('MessageView citations', () => {
  it('renders [S#] as a chip with document name and page, opening the citation panel with the verbatim snippet', async () => {
    const onOpen = (c: CitationDTO) => c;
    render(<MessageView message={msg()} onOpenCitation={onOpen} />);
    const chip = screen.getByRole('button', { name: /table-report\.pdf.*page 2/i });
    expect(chip).toBeInTheDocument();
    expect(screen.queryByText(/\[S1\]/)).not.toBeInTheDocument();
  });

  it('calls onOpenCitation with the citation when the chip is clicked', async () => {
    const opened: CitationDTO[] = [];
    render(<MessageView message={msg()} onOpenCitation={(c) => opened.push(c)} />);
    await userEvent.click(screen.getByRole('button', { name: /table-report\.pdf/i }));
    expect(opened).toHaveLength(1);
    expect(opened[0]!.snippet).toBe('EMEA | Q3 | 4.2M');
  });

  it('renders text containing HTML as plain text', () => {
    render(<MessageView message={msg({ content: '<img src=x onerror=alert(1)> <b>bold</b>', citations: [] })} onOpenCitation={() => {}} />);
    expect(screen.getByText(/<img src=x onerror=alert\(1\)> <b>bold<\/b>/)).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('b')).toBeNull();
  });
});

describe('CitationPanel', () => {
  it('shows document, version, page, verbatim snippet in a blockquote and a download link', () => {
    render(<CitationPanel citation={cit()} onClose={() => {}} />);
    expect(screen.getByText('table-report.pdf')).toBeInTheDocument();
    expect(screen.getByText(/v1/)).toBeInTheDocument();
    expect(screen.getByText(/page 2/i)).toBeInTheDocument();
    const quote = screen.getByText('EMEA | Q3 | 4.2M');
    expect(quote.closest('blockquote')).not.toBeNull();
    expect(screen.getByRole('link', { name: /download/i })).toHaveAttribute('href', '/api/documents/doc-1/file');
    expect(screen.queryByText(/superseded/i)).not.toBeInTheDocument();
  });

  it('labels a superseded version as "v1 (superseded)"', () => {
    render(<CitationPanel citation={cit({ superseded: true })} onClose={() => {}} />);
    expect(screen.getByText('v1 (superseded)')).toBeInTheDocument();
  });
});

describe('MessageView states', () => {
  it('renders a refusal distinctly, with the exact refusal text and a hint', () => {
    render(<MessageView message={msg({ content: REFUSAL_TEXT, refused: true, citations: [] })} onOpenCitation={() => {}} />);
    const el = screen.getByText(REFUSAL_TEXT);
    expect(el.closest('[data-kind="refusal"]')).not.toBeNull();
    expect(screen.getByText(/try rephrasing/i)).toBeInTheDocument();
  });

  it('renders a tombstoned message as "Source deleted"', () => {
    render(<MessageView message={msg({ content: '', removedReason: 'source_deleted', citations: [] })} onOpenCitation={() => {}} />);
    expect(screen.getByText(/source deleted/i).closest('[data-kind="removed"]')).not.toBeNull();
  });
});
