import { ChatShell } from '../../../../components/ChatShell';

export default async function ChatIdPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ChatShell initialId={id} />;
}
