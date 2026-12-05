function outer(count: number): number {
  function inner(step: number): number {
    return step * 2;
  }
  return inner(count);
}

export { outer };
