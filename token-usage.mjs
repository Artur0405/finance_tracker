// Only log the provider's counters. Model output may contain statement data.
export function logTokenUsage(mode, usage, model) {
  if (
    !Number.isSafeInteger(usage?.input_tokens) ||
    usage.input_tokens < 0 ||
    !Number.isSafeInteger(usage?.output_tokens) ||
    usage.output_tokens < 0
  )
    return;

  console.info(
    JSON.stringify({
      event: 'openai_token_usage',
      mode,
      model: model ?? null,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
    }),
  );
}
