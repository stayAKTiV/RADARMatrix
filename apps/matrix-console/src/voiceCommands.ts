export type VoiceDestination =
  | 'overview'
  | 'chat'
  | 'agents'
  | 'skills'
  | 'knowledge'
  | 'tasks'
  | 'connections'
  | 'operator'
  | 'ide'
  | 'cloud'
  | 'halo';

export type VoiceCommand =
  | { kind: 'navigate'; destination: VoiceDestination; label: string }
  | { kind: 'stop' }
  | { kind: 'unknown'; transcript: string };

const destinations: Array<{ destination: VoiceDestination; label: string; terms: string[] }> = [
  { destination: 'overview', label: 'Overview', terms: ['overview', 'home', 'home screen', 'dashboard', 'main screen', 'neural home'] },
  { destination: 'chat', label: 'RADAR Chat', terms: ['chat', 'conversation', 'talk to radar', 'radar chat', 'command interface'] },
  { destination: 'agents', label: 'Agent Network', terms: ['agents', 'agent', 'agent network', 'agent directory', 'specialists'] },
  { destination: 'skills', label: 'Skills Library', terms: ['skills', 'skill', 'skills library', 'skill library', 'app library', 'capabilities'] },
  { destination: 'knowledge', label: 'Knowledge Centre', terms: ['knowledge', 'knowledge centre', 'knowledge center', 'files', 'file centre', 'memory', 'workspace context'] },
  { destination: 'tasks', label: 'Task Centre', terms: ['tasks', 'task', 'task centre', 'task center', 'task queue', 'work queue'] },
  { destination: 'connections', label: 'Connections', terms: ['connections', 'connection status', 'network', 'providers', 'system status', 'integrations'] },
  { destination: 'operator', label: 'Operator Screen', terms: ['operator', 'operator screen', 'approvals', 'approval queue', 'control room'] },
  { destination: 'ide', label: 'Matrix IDE', terms: ['ide', 'matrix ide', 'matrix terminal', 'terminal', 'editor', 'code workspace'] },
  { destination: 'cloud', label: 'Cloud Computer', terms: ['cloud', 'cloud computer', 'remote computer', 'cloud desktop', 'remote desktop'] },
  { destination: 'halo', label: 'Halo OS', terms: ['halo', 'halo os', 'halo desktop', 'desktop', 'launcher'] },
];

export function parseVoiceCommand(transcript: string): VoiceCommand {
  const normalized = transcript.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return { kind: 'unknown', transcript };
  if (/\b(stop|cancel|go quiet|sleep|stand down)\b/.test(normalized)) return { kind: 'stop' };
  const match = destinations.find((item) => item.terms.some((term) => normalized.includes(term)));
  return match
    ? { kind: 'navigate', destination: match.destination, label: match.label }
    : { kind: 'unknown', transcript };
}

export function voiceReply(command: VoiceCommand): string {
  if (command.kind === 'navigate') return `Opening ${command.label}.`;
  if (command.kind === 'stop') return 'Voice control paused.';
  return 'I heard you, but I do not have a safe portal command for that yet.';
}
