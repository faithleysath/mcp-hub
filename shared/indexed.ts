export function atIndex<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError("Index out of bounds");
  return value;
}
