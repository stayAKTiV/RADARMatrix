import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2 } from 'lucide-react';
import { parseVoiceCommand, voiceReply } from './voiceCommands';
import type { VoiceDestination } from './voiceCommands';

type RecognitionEvent = Event & { results: { length: number; [index: number]: { [index: number]: { transcript: string } } } };
type RecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type RecognitionConstructor = new () => RecognitionLike;

type Props = {
  enabled: boolean;
  onNavigate: (destination: VoiceDestination) => void;
  onDeactivate: () => void;
  onStateChange: (state: 'idle' | 'listening' | 'speaking' | 'unsupported' | 'error') => void;
};

function getRecognition(): RecognitionLike | null {
  const candidate = window as Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  const Constructor = candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition;
  return Constructor ? new Constructor() : null;
}

export function VoiceControl({ enabled, onNavigate, onDeactivate, onStateChange }: Props) {
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const [supported, setSupported] = useState(true);

  useEffect(() => {
    if (!enabled) {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      onStateChange('idle');
      return;
    }

    const recognition = getRecognition();
    if (!recognition) {
      setSupported(false);
      onStateChange('unsupported');
      return;
    }

    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = 'en-GB';
    recognition.onresult = (event) => {
      const result = event.results[event.results.length - 1]?.[0]?.transcript ?? '';
      const command = parseVoiceCommand(result);
      if (command.kind === 'navigate') onNavigate(command.destination);
      if (command.kind === 'stop') {
        recognition.stop();
        onDeactivate();
      }
      speak(voiceReply(command), onStateChange);
    };
    recognition.onend = () => {
      if (enabled) {
        try {
          recognition.start();
          onStateChange('listening');
        } catch {
          onStateChange('error');
        }
      }
    };
    recognition.onerror = () => onStateChange('error');
    recognitionRef.current = recognition;
    try {
      recognition.start();
      onStateChange('listening');
    } catch {
      onStateChange('error');
    }
    return () => {
      recognition.onend = null;
      recognition.stop();
      recognitionRef.current = null;
    };
  }, [enabled, onNavigate, onDeactivate, onStateChange]);

  if (!enabled) return null;
  return (
    <div className={`voice-status ${supported ? 'is-supported' : 'is-unsupported'}`} role="status" aria-live="polite">
      {supported ? <Mic size={14} /> : <MicOff size={14} />}
      <span>{supported ? 'VOICE ON · SAY A DESTINATION' : 'VOICE INPUT UNAVAILABLE'}</span>
      {supported && <Volume2 size={13} aria-hidden="true" />}
    </div>
  );
}

function speak(text: string, onStateChange: Props['onStateChange']) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-GB';
  utterance.rate = 1;
  utterance.onstart = () => onStateChange('speaking');
  utterance.onend = () => onStateChange('listening');
  utterance.onerror = () => onStateChange('error');
  window.speechSynthesis.speak(utterance);
}
