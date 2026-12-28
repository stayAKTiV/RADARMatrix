/**
 * Neural node registry for the RADARMatrix console.
 *
 * Maps each real Matrix module to route metadata and availability state.
 * Visible/clickable navigation nodes are attached to real wireframe vertices
 * inside NeuralBrain3D; they are not positioned by viewport percentages.
 * x/y remain only as legacy contextual metadata for panel placement.
 */
export type NeuralScreenId =
  | 'overview'
  | 'chat'
  | 'agents'
  | 'skills'
  | 'knowledge'
  | 'tasks'
  | 'shorts'
  | 'connections'
  | 'operator'
  | 'ide'
  | 'cloud'
  | 'halo';

export type NeuralNodeAvailability = 'implemented' | 'planned' | 'unavailable';

export interface NeuralNodeLayout {
  /** Contextual horizontal hint retained for panel placement. */
  x: number;
  /** Contextual vertical hint retained for legacy layout metadata. */
  y: number;
  /** Existing application route for this module. */
  route: string;
  description: string;
  availability: NeuralNodeAvailability;
}

export const neuralNodeLayout: Record<NeuralScreenId, NeuralNodeLayout> = {
  overview: {
    x: 50,
    y: 14,
    route: '/overview',
    description: 'Workspace overview and architecture status',
    availability: 'implemented',
  },
  chat: {
    x: 70,
    y: 20,
    route: '/chat',
    description: 'Grounded conversation with live model and plan preview',
    availability: 'implemented',
  },
  agents: {
    x: 85,
    y: 35,
    route: '/agents',
    description: 'Specialist agent directory (plan-only routing)',
    availability: 'implemented',
  },
  skills: {
    x: 88,
    y: 55,
    route: '/skills',
    description: 'Skill registry, manifest integrity and the full radar-vibe-queue pack',
    availability: 'implemented',
  },
  knowledge: {
    x: 79,
    y: 74,
    route: '/knowledge',
    description: 'Knowledge cues the model is grounded in',
    availability: 'implemented',
  },
  tasks: {
    x: 61,
    y: 85,
    route: '/tasks',
    description: 'Planning, approval and execution states',
    availability: 'implemented',
  },
  shorts: {
    x: 50,
    y: 72,
    route: '/shorts',
    description: 'Naruto Shippuden Shorts: fight queue, rights posture and publishing state',
    availability: 'implemented',
  },
  ide: {
    x: 39,
    y: 85,
    route: '/ide',
    description: 'Matrix IDE: code editor, explorer and terminal',
    availability: 'implemented',
  },
  connections: {
    x: 21,
    y: 74,
    route: '/connections',
    description: 'Integration catalogue and live connector checks',
    availability: 'implemented',
  },
  operator: {
    x: 12,
    y: 55,
    route: '/operator',
    description: 'Approval-aware operator workflows',
    availability: 'planned',
  },
  cloud: {
    x: 15,
    y: 35,
    route: '/cloud',
    description: 'No connected remote execution host',
    availability: 'unavailable',
  },
  halo: {
    x: 30,
    y: 20,
    route: '/halo',
    description: 'Halo OS desktop shell, local window state and route launchers',
    availability: 'implemented',
  },
};