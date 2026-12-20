export const videoFields = ['video_provider', 'video_base_url', 'video_api_key', 'nine_axis_view_video_model'];
export const scalarConfigurationKeys=[
  ...['codex','claude','agv'].flatMap(h=>['api_key','base_url','models'].map(key=>`${h}_${key}`)),
  'claude_path','agv_path','codex_home','codex_repair_sse','agv_protocol','agv_slow_response_redirect',
  'image_compact_threshold',...['codex','claude','agv'].flatMap(h=>[`${h}_image_compact_threshold`,`${h}_request_compact_mib`]),
  'agv_image_deduplicate','claude_image_deduplicate','krita_max_instances','update_check','DISPLAY','WAYLAND_DISPLAY','QT_QPA_PLATFORM',
  'openai_image_models','google_image_models','openai_image_base_url','openai_image_api_key','google_image_base_url','google_image_api_key','google_image_protocol',
  ...videoFields,
];

// A blank value means unconfigured. Keep unrelated empty process variables
// (notably PATH) intact when constructing the child environment.
export function configurationSources(file: NodeJS.ProcessEnv, environment: NodeJS.ProcessEnv, defaults: NodeJS.ProcessEnv = {}) {
  const nonempty = (values: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(values)
    .filter((entry): entry is [string, string] => !!entry[1]?.trim()));
  const local = nonempty(file), startup = nonempty(environment);
  const layers = [['environment', startup], ['file', local], ['default', defaults]] as const;
  // Resolve aliases within each source before falling back to the next source.
  function select(keys: readonly string[]) {
    for (const [source, values] of layers) for (const key of keys) {
      const value = Object.hasOwn(values, key) && values[key]?.trim();
      if (value) return { key, value, source };
    }
  }
  const effective = layers.reduceRight<NodeJS.ProcessEnv>((env, [, values]) => ({ ...env, ...values }), environment);
  // Retired project settings must not reach a child CLI even through an old .env.
  for (const key of ['custom_provider', 'provider_api_key', 'provider_base_url', 'image_api_key', 'image_base_url', 'image_model', 'high_model', 'medium_model']) {
    delete effective[key];
  }
  return { select, file: local, defaults, effective };
}

export type ConfigurationSources = ReturnType<typeof configurationSources>;
