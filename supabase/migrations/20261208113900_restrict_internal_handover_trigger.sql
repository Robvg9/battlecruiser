-- Internal trigger function, not an application RPC.
-- Preserve the owner and service_role grants and the existing trigger.
REVOKE EXECUTE ON FUNCTION public.bc7_sync_pending_handover_after_final_correction() FROM PUBLIC, anon, authenticated;
