import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DELETE_ALL_PHRASE, REFUSAL_TEXT } from '@rag/shared';
import type { CitationDTO } from '@rag/shared';
import { apiError, controlledSse, doc, json, stubFetch } from './helpers';
import { redirectToLogin } from '../lib/nav';
import { streamChat } from '../lib/sse';
import { UploadZone } from '../components/UploadZone';
import { CitationPanel } from '../components/CitationPanel';
import { DocumentTable } from '../components/DocumentTable';
import { AccountMenu } from '../components/AccountMenu';
import { ChatShell } from '../components/ChatShell';
import { AppShell } from '../components/AppShell';
import DocumentsPage from '../app/(app)/documents/page';

vi.mock('../lib/nav', () => ({ redirectToLogin: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/documents' }));
vi.mock('next/link', () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

beforeEach(() => vi.mocked(redirectToLogin).mockClear());

const cit: CitationDTO = { marker: 1, documentId: 'doc-1', documentName: 'table-report.pdf', versionId: 'v', version: 1, page: 2, snippet: 'EMEA | Q3 | 4.2M', superseded: false };

describe('file input focus visibility', () => {
  it('wires the focusable input to a label that shows a focus ring (peer)', () => {
    render(<UploadZone onUploaded={() => {}} documentId="d1" />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    input.focus();
    expect(input).toHaveFocus();
    expect(input.className).toMatch(/\bpeer\b/);
    const label = document.querySelector(`label[for="${input.id}"]`) as HTMLElement;
    expect(label.className).toMatch(/peer-focus-visible:/);
    expect(label.previousElementSibling).toBe(input);
  });
  it('does the same in the drop zone', () => {
    render(<UploadZone onUploaded={() => {}} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const label = document.querySelector(`label[for="${input.id}"]`) as HTMLElement;
    expect(input.className).toMatch(/\bpeer\b/);
    expect(label.className).toMatch(/peer-focus-visible:/);
    expect(label.previousElementSibling).toBe(input);
  });
});

describe('401 on the chat stream', () => {
  it('redirects to /login like api()', async () => {
    stubFetch({ 'POST /api/chat': () => apiError(401, 'UNAUTHENTICATED', 'Authentication required') });
    await expect(streamChat({ question: 'q' }, () => {}, new AbortController().signal)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(redirectToLogin).toHaveBeenCalled();
  });
});

describe('429 message', () => {
  it('shows the rate-limit message from the API on upload', async () => {
    stubFetch({ 'POST /api/documents': () => apiError(429, 'RATE_LIMITED', 'Too many uploads. Try again later.') });
    render(<UploadZone onUploaded={() => {}} />);
    await userEvent.upload(document.querySelector('input[type="file"]')!, new File(['x'], 'a.txt'), { applyAccept: false });
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many uploads. Try again later.');
  });
});

describe('ids are URL-encoded', () => {
  it('encodes the document id in the citation download href', () => {
    render(<CitationPanel citation={{ ...cit, documentId: 'a/b c' }} onClose={() => {}} />);
    expect(screen.getByRole('link', { name: /download/i })).toHaveAttribute('href', '/api/documents/a%2Fb%20c/file');
  });
  it('encodes ids in delete and replace requests', async () => {
    const f = stubFetch({
      'DELETE /api/documents/x%2Fy': () => new Response(null, { status: 204 }),
      'POST /api/documents/x%2Fy/versions': () => json({ document: doc(), unchanged: false }, 202),
    });
    const onChanged = vi.fn();
    render(<DocumentTable documents={[doc({ id: 'x/y' })]} onChanged={onChanged} />);
    expect(screen.getByRole('link', { name: /download/i })).toHaveAttribute('href', '/api/documents/x%2Fy/file');
    await userEvent.upload(document.querySelector('input[type="file"]')!, new File(['x'], 'a.txt'), { applyAccept: false });
    await waitFor(() => expect(f).toHaveBeenCalledWith('/api/documents/x%2Fy/versions', expect.anything()));
    await userEvent.click(screen.getByRole('button', { name: 'Delete a.txt' }));
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    expect(f).toHaveBeenCalledWith('/api/documents/x%2Fy', expect.objectContaining({ method: 'DELETE' }));
  });
});

describe('accessible names and keyboard', () => {
  it('names the Replace control after the document', () => {
    render(<DocumentTable documents={[doc()]} onChanged={() => {}} />);
    expect(screen.getByLabelText('Replace a.txt')).toBeInTheDocument();
  });
  it('Escape closes the delete confirmation and returns focus to the Delete button', async () => {
    render(<DocumentTable documents={[doc()]} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete a.txt' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete a.txt' })).toHaveFocus();
  });
  it('Escape closes the account popover and returns focus to its trigger', async () => {
    render(<AccountMenu user={{ id: 'u', email: 'me@example.test', createdAt: '' }} />);
    const trigger = screen.getByRole('button', { name: 'me@example.test' });
    await userEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'Log out' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe('destructive confirmations', () => {
  it('does not call the API for a document delete until confirmed', async () => {
    const f = stubFetch({ 'DELETE /api/documents/d1': () => new Response(null, { status: 204 }) });
    render(<DocumentTable documents={[doc()]} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete a.txt' }));
    expect(f).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(f).not.toHaveBeenCalled();
  });
  it('delete all needs the exact phrase and a submit', async () => {
    const f = stubFetch({
      'GET /api/documents': () => json({ documents: [doc()] }),
      'DELETE /api/documents': () => json({ deleted: 1 }),
    });
    render(<DocumentsPage />);
    await userEvent.click(await screen.findByRole('button', { name: /delete all documents/i }));
    const submit = screen.getByRole('button', { name: 'Delete all' });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox'), 'delete all');
    expect(submit).toBeDisabled();
    expect(f.mock.calls.some(([, i]) => i?.method === 'DELETE')).toBe(false);
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.type(screen.getByRole('textbox'), DELETE_ALL_PHRASE);
    await userEvent.click(submit);
    await waitFor(() => expect(f.mock.calls.some(([, i]) => i?.method === 'DELETE')).toBe(true));
    const call = f.mock.calls.find(([, i]) => i?.method === 'DELETE')!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({ confirm: DELETE_ALL_PHRASE });
  });
  it('delete account asks for the email first and sends it', async () => {
    const f = stubFetch({ 'DELETE /api/account': () => new Response(null, { status: 204 }) });
    render(<AccountMenu user={{ id: 'u', email: 'me@example.test', createdAt: '' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'me@example.test' }));
    await userEvent.click(screen.getByRole('button', { name: /delete account/i }));
    expect(f).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Confirm email'), 'me@example.test');
    expect(f).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(f).toHaveBeenCalled());
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body))).toEqual({ email: 'me@example.test' });
  });
});

describe('AppShell session check', () => {
  const meta = { 'GET /api/meta': () => json({ llmProvider: 'anthropic' }) };
  it('redirects to /login only on 401', async () => {
    stubFetch({ ...meta, 'GET /api/auth/me': () => apiError(401, 'UNAUTHENTICATED', 'Authentication required') });
    render(<AppShell>child</AppShell>);
    await waitFor(() => expect(redirectToLogin).toHaveBeenCalled());
  });
  it('shows an error state (no redirect) on other failures', async () => {
    stubFetch({ ...meta, 'GET /api/auth/me': () => apiError(500, 'INTERNAL', 'Something broke') });
    render(<AppShell>child</AppShell>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something broke');
    expect(redirectToLogin).not.toHaveBeenCalled();
  });
});

describe('ChatShell flow', () => {
  const conv = { id: 'c1', title: 'First chat', createdAt: '2026-12-10T10:00:00Z' };
  const hang = () => new Promise<Response>(() => {});
  async function ask(text = 'hello?') {
    await userEvent.type(screen.getByLabelText('Your question'), `${text}{Enter}`);
  }

  it('replace swaps the draft text', async () => {
    const sse = controlledSse();
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [] }), 'POST /api/chat': () => sse.response(), 'GET /api/conversations/c1': hang });
    render(<ChatShell />);
    await ask();
    sse.send({ type: 'meta', conversationId: 'c1', messageId: 'm1' });
    sse.send({ type: 'token', text: 'first draft' });
    expect(await screen.findByText('first draft')).toBeInTheDocument();
    sse.send({ type: 'replace', text: 'corrected answer' });
    expect(await screen.findByText('corrected answer')).toBeInTheDocument();
    expect(screen.queryByText('first draft')).not.toBeInTheDocument();
    sse.close();
  });

  it('shows an error event message', async () => {
    const sse = controlledSse();
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [] }), 'POST /api/chat': () => sse.response(), 'GET /api/conversations/c1': () => json({ conversation: conv, messages: [] }) });
    render(<ChatShell />);
    await ask();
    sse.send({ type: 'meta', conversationId: 'c1', messageId: 'm1' });
    sse.send({ type: 'error', message: 'The answer service is unavailable. Please try again.' });
    sse.close();
    expect(await screen.findByRole('alert')).toHaveTextContent('The answer service is unavailable. Please try again.');
  });

  it('reports a stream that ends without done as interrupted', async () => {
    const sse = controlledSse();
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [] }), 'POST /api/chat': () => sse.response(), 'GET /api/conversations/c1': () => json({ conversation: conv, messages: [] }) });
    render(<ChatShell />);
    await ask();
    sse.send({ type: 'meta', conversationId: 'c1', messageId: 'm1' });
    sse.send({ type: 'token', text: 'partial' });
    sse.close();
    expect(await screen.findByRole('alert')).toHaveTextContent('The answer was interrupted. Please try again.');
  });

  it('aborts the request on unmount without showing an error', async () => {
    const sse = controlledSse();
    let signal: AbortSignal | undefined;
    stubFetch({
      'GET /api/conversations': () => json({ conversations: [] }),
      'POST /api/chat': (init) => {
        signal = init!.signal as AbortSignal;
        signal.addEventListener('abort', () => sse.error(new DOMException('Aborted', 'AbortError')));
        return sse.response();
      },
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(<ChatShell />);
    await ask();
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal!.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(errors).not.toHaveBeenCalled();
  });

  it('styles a refused answer as a refusal as soon as the stream is done', async () => {
    const sse = controlledSse();
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [] }), 'POST /api/chat': () => sse.response(), 'GET /api/conversations/c1': hang });
    render(<ChatShell />);
    await ask();
    sse.send({ type: 'meta', conversationId: 'c1', messageId: 'm1' });
    sse.send({ type: 'token', text: REFUSAL_TEXT });
    sse.send({ type: 'done', refused: true });
    sse.close();
    const el = await screen.findByText(REFUSAL_TEXT);
    await waitFor(() => expect(el.closest('[data-kind="refusal"]')).not.toBeNull());
    expect(screen.getByText(/try rephrasing/i)).toBeInTheDocument();
  });

  it('opens the citation panel from a chip with snippet, version and page', async () => {
    const sse = controlledSse();
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [] }), 'POST /api/chat': () => sse.response(), 'GET /api/conversations/c1': hang });
    render(<ChatShell />);
    await ask();
    sse.send({ type: 'meta', conversationId: 'c1', messageId: 'm1' });
    sse.send({ type: 'token', text: 'EMEA was 4.2M [S1].' });
    sse.send({ type: 'citations', citations: [cit] });
    sse.send({ type: 'done', refused: false });
    sse.close();
    await userEvent.click(await screen.findByRole('button', { name: /table-report\.pdf/i }));
    const panel = screen.getByRole('complementary', { name: 'Citation' });
    expect(within(panel).getByText('EMEA | Q3 | 4.2M').closest('blockquote')).not.toBeNull();
    expect(panel).toHaveTextContent('v1 · page 2');
  });

  it('disables conversation delete while an answer is streaming', async () => {
    const sse = controlledSse();
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [conv] }), 'POST /api/chat': () => sse.response(), 'GET /api/conversations/c1': hang });
    render(<ChatShell />);
    const del = await screen.findByRole('button', { name: /delete conversation first chat/i });
    expect(del).toBeEnabled();
    await ask();
    sse.send({ type: 'meta', conversationId: 'c1', messageId: 'm1' });
    await waitFor(() => expect(del).toBeDisabled());
    sse.close();
  });

  it('offers a conversation picker on narrow screens', async () => {
    stubFetch({ 'GET /api/conversations': () => json({ conversations: [conv] }) });
    render(<ChatShell />);
    expect(await screen.findByRole('combobox', { name: /conversation/i })).toBeInTheDocument();
  });
});
