/** "170 credits", "1 credit", "0.4 credits": one decimal is enough, and every AI credit amount reads the same. */
export function credits(amount: number): string {
  const text = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(amount);
  return `${text} ${text === '1' ? 'credit' : 'credits'}`;
}
