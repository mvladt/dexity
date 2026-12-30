// Сервер отдаёт время из SQLite — это UTC без пометки о поясе.
export function toIsoDate(date: string): string {
  return date.includes('T') ? date : `${date.replace(' ', 'T')}Z`;
}

// «в 15:40», а для другого дня — «31 декабря в 02:10», по местному времени.
export function formatResetTime(iso: string): string {
  // Округляем вверх до минуты, чтобы не позвать писать раньше времени.
  const date = new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000);
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === new Date().toDateString()) return `в ${time}`;
  return `${date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })} в ${time}`;
}
