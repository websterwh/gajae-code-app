import { useQuery } from '@tanstack/react-query';
import { Bot } from 'lucide-react';
import { NavLink } from 'react-router-dom';

import { authenticatedFetch } from '../../../utils/api';

export default function AcpNavigationLink() {
  const enabled = useQuery({
    queryKey: ['acp-agents-available'],
    queryFn: async () => {
      const response = await authenticatedFetch('/api/acp/agents');
      if (!response.ok) return false;
      const data = await response.json();
      return data.registryEnabled === true || (Array.isArray(data.agents) && data.agents.length > 0);
    },
    staleTime: 60_000,
    retry: false,
  }).data === true;
  if (!enabled) return null;
  return <NavLink to="/acp" className={({ isActive }) => `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-accent ${isActive ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>
    <Bot className="size-4" aria-hidden />ACP agents
  </NavLink>;
}
