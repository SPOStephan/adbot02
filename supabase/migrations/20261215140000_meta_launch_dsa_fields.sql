-- EU-Pflichtangaben (Digital Services Act) für neue Anzeigengruppen.
-- Meta verlangt für Anzeigen in der EU `dsa_beneficiary` (wer beworben wird)
-- und `dsa_payor` (wer zahlt), sofern im Werbekonto keine Standardwerte
-- hinterlegt sind. Diese Migration erlaubt beide Schlüssel in der AD_SET-
-- Allowlist der Launch-Vorlagen. Sonst unverändert gegenüber
-- 20260729230000_meta_launch_chain.sql.

create or replace function public.meta_launch_payload_keys_allowed(
  p_object_type text,
  p_payload jsonb
)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_key text;
  v_allowed text[];
begin
  if jsonb_typeof(p_payload) <> 'object' then
    return false;
  end if;

  v_allowed := case p_object_type
    when 'CAMPAIGN' then array[
      'adlabels', 'bid_strategy', 'budget_schedule_specs', 'buying_type',
      'campaign_optimization_type', 'daily_budget',
      'is_adset_budget_sharing_enabled', 'is_skadnetwork_attribution',
      'is_using_l3_schedule', 'iterative_split_test_configs',
      'lifetime_budget', 'name', 'objective', 'pacing_type',
      'promoted_object', 'smart_promotion_type', 'source_campaign_id',
      'special_ad_categories', 'special_ad_category_country', 'spend_cap',
      'status', 'topline_id'
    ]::text[]
    when 'AD_SET' then array[
      'adlabels', 'adset_schedule', 'attribution_spec', 'bid_adjustments',
      'bid_amount', 'bid_constraints', 'bid_strategy', 'billing_event',
      'campaign_id', 'campaign_spec', 'daily_budget',
      'daily_min_spend_target', 'daily_spend_cap', 'destination_type',
      'dsa_beneficiary', 'dsa_payor',
      'end_time', 'frequency_control_specs', 'instagram_user_id',
      'is_dynamic_creative', 'lifetime_budget', 'lifetime_imps',
      'lifetime_min_spend_target', 'lifetime_spend_cap', 'name',
      'optimization_goal', 'optimization_sub_event', 'pacing_type',
      'promoted_object', 'regional_regulated_categories', 'start_time',
      'status', 'targeting', 'time_based_ad_rotation_id_blocks',
      'time_based_ad_rotation_intervals'
    ]::text[]
    when 'CREATIVE' then array[
      'adlabels', 'applink_treatment', 'asset_feed_spec',
      'authorization_category', 'branded_content_sponsor_page_id',
      'call_to_action_type', 'categorization_criteria',
      'collaborative_ads_lsb_image_bank_id', 'contextual_multi_ads',
      'creative_sourcing_spec', 'degrees_of_freedom_spec',
      'destination_set_id', 'dynamic_ad_voice', 'enable_direct_install',
      'enable_launch_instant_app', 'facebook_branded_content',
      'format_transformation_spec', 'generative_asset_spec', 'image_crops',
      'image_hash', 'image_url', 'instagram_branded_content',
      'instagram_permalink_url', 'instagram_user_id',
      'link_destination_display_url', 'link_url',
      'marketing_message_structured_spec', 'media_sourcing_spec',
      'messenger_sponsored_message', 'name', 'object_id',
      'object_store_url', 'object_store_urls', 'object_story_id',
      'object_story_spec', 'object_type', 'object_url',
      'platform_customizations', 'portrait_customizations',
      'recommender_settings', 'source_instagram_media_id', 'template_url',
      'template_url_spec', 'thumbnail_url', 'url_tags', 'video_id'
    ]::text[]
    when 'AD' then array[
      'ad_schedule_end_time', 'ad_schedule_start_time', 'adlabels',
      'adset_id', 'audience_id', 'authorization_category',
      'conversion_domain', 'creative', 'creative_asset_groups_spec',
      'creative_automation_spec', 'dataset_split_specs', 'date_format',
      'display_sequence', 'engagement_audience', 'include_demolink_hashes',
      'name', 'priority', 'source_ad_id', 'status', 'tracking_specs'
    ]::text[]
    else null
  end;

  if v_allowed is null then
    return false;
  end if;

  for v_key in
    select allowed_key.value
    from pg_catalog.jsonb_object_keys(p_payload) as allowed_key(value)
  loop
    if not (v_key = any(v_allowed)) then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

revoke all on function public.meta_launch_payload_keys_allowed(text, jsonb)
  from public, anon, authenticated;
