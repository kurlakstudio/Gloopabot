import { useMutation, useQueryClient } from '@tanstack/react-query';
import { postAction, type Action, type ActionResult, type ApiError } from './api';
import { actionBody, actionKey } from './actions';

/** Ключи read-моделей, которые действие может изменить — после него перечитываем все три. */
export const SCREEN_KEYS = [['slime'], ['work'], ['items'], ['map'], ['biome'], ['afk'], ['house'], ['building'], ['me'], ['trade'], ['realm'], ['profile'], ['feed'], ['world'], ['hud']];

/**
 * Действие игрока с сайта: POST /api/action/<name>, после — инвалидация read-моделей React Query.
 * Ошибка сервиса остаётся в error (ApiError с кодом) до следующего нажатия.
 */
export function useAction(slimeId: number | null) {
  const qc = useQueryClient();
  const mutation = useMutation<ActionResult, ApiError, Action>({
    mutationFn: (a) => postAction(a.name, actionBody(a, slimeId)),
    onSettled: () => { for (const key of SCREEN_KEYS) qc.invalidateQueries({ queryKey: key }); }
  });
  return {
    act: (a: Action) => mutation.mutate(a),
    pendingKey: mutation.isPending && mutation.variables ? actionKey(mutation.variables) : null,
    error: mutation.isError ? mutation.error : null,
    /** Ответ последнего удавшегося действия (исход боя, текст сводки) и само действие. */
    result: mutation.isSuccess ? mutation.data.result : null,
    last: mutation.isSuccess && mutation.variables ? mutation.variables : null,
    reset: mutation.reset
  };
}
