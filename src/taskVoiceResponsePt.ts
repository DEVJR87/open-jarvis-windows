/**
 * V6-B3 / Voz natural de tarefas — função pura, sem acesso ao disco, APIs ou Windows.
 * Respostas após a atualização local do HUD; não declara persistência no servidor.
 */
export type TaskVoiceAction = 'adicionar_tarefa' | 'concluir_tarefa' | 'eliminar_tarefa';

export interface TaskVoiceResult<T> {
  tasks: T[];
  outcome: 'success' | 'not_found' | 'ambiguous' | 'already_done' | 'invalid';
  reply: string;
}

const normalizeTaskTitle = (value: string): string =>
  String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Conserva todos os campos da tarefa original. Se houver várias correspondências
 * parciais, pede esclarecimento em vez de apagar/concluir tarefas erradas.
 */
export function applyTaskVoiceAction<T extends { id: string; title: string; done: boolean }>(
  existingTasks: readonly T[],
  action: TaskVoiceAction,
  description: string,
  createTask: (title: string) => T,
  speechLang: 'pt-PT' | 'pt-BR' = 'pt-PT'
): TaskVoiceResult<T> {
  const current = [...existingTasks];
  const title = String(description || '').trim();
  const key = normalizeTaskTitle(title);
  const ptBr = speechLang === 'pt-BR';
  if (!key || key === 'aviso agendado') {
    return { tasks: current, outcome: 'invalid', reply: 'Diz-me qual é a tarefa, por favor.' };
  }
  if (action === 'adicionar_tarefa') {
    const task = createTask(title);
    return {
      tasks: [task, ...current],
      outcome: 'success',
      reply: ptBr ? `Adicionei "${title}" à sua lista de tarefas.` : `Adicionei «${title}» à tua lista de tarefas.`,
    };
  }

  const exactTitleMatches = current.filter((t) => normalizeTaskTitle(t.title) === key);
  const partialMatches = current.filter((t) => normalizeTaskTitle(t.title).includes(key));
  const candidates = exactTitleMatches.length ? exactTitleMatches : partialMatches;
  if (!candidates.length) {
    return { tasks: current, outcome: 'not_found', reply: `Não encontrei a tarefa «${title}» na lista.` };
  }
  if (candidates.length !== 1) {
    return { tasks: current, outcome: 'ambiguous', reply: `Encontrei várias tarefas relacionadas com «${title}». Diz-me qual delas queres alterar.` };
  }
  const selected = candidates[0];
  if (action === 'concluir_tarefa') {
    if (selected.done) {
      return { tasks: current, outcome: 'already_done', reply: `A tarefa «${selected.title}» já estava concluída.` };
    }
    return {
      tasks: current.map((t) => t.id === selected.id ? { ...t, done: true } : t),
      outcome: 'success',
      reply: ptBr ? `Pronto. Marquei "${selected.title}" como concluída.` : `Feito. Marquei «${selected.title}» como concluída.`,
    };
  }
  return {
    tasks: current.filter((t) => t.id !== selected.id),
    outcome: 'success',
    reply: ptBr ? `Removi "${selected.title}" da sua lista.` : `Já retirei «${selected.title}» da tua lista.`,
  };
}
