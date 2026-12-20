import type { ReactNode } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Home01Icon,
  UserIcon,
  SearchIcon,
  Settings01Icon,
  NotificationIcon,
} from '@hugeicons/core-free-icons';

/**
 * RADARMatrix's shared icon entry point.
 * Keep the free Stroke Rounded family consistent: 24px source grid,
 * 1.5px stroke, currentColor inheritance, and no one-off icon packages.
 */
const iconProps = { size: 17, strokeWidth: 1.5, color: 'currentColor' } as const;

export const radarIcons: Record<'overview' | 'agents' | 'skills' | 'control' | 'notifications', ReactNode> = {
  overview: <HugeiconsIcon icon={Home01Icon} {...iconProps} />,
  agents: <HugeiconsIcon icon={UserIcon} {...iconProps} />,
  skills: <HugeiconsIcon icon={SearchIcon} {...iconProps} />,
  control: <HugeiconsIcon icon={Settings01Icon} {...iconProps} />,
  notifications: <HugeiconsIcon icon={NotificationIcon} {...iconProps} />,
};
