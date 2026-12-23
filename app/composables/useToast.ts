export interface Toast {
  id: number
  message: string
  type: 'info' | 'error'
}

let nextId = 0

/** Messages brefs affichés en bas de l'écran (voir AppToasts.vue). */
export const useToast = () => {
  const toasts = useState<Toast[]>('toasts', () => [])

  const show = (message: string, type: Toast['type'] = 'info') => {
    const id = nextId++
    toasts.value = [...toasts.value.filter((t) => t.message !== message), { id, message, type }]
    setTimeout(() => {
      toasts.value = toasts.value.filter((t) => t.id !== id)
    }, 4500)
  }

  return { toasts, show, showError: (message: string) => show(message, 'error') }
}
