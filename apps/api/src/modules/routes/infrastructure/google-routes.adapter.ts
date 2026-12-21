import { tracePlanner } from '../../ai-planning/debug/planner-trace';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { RouteTravelMode, RoutesPort, TransitRouteEstimate, TransitRouteInput } from '../domain/routes.port';

interface GoogleRoutesResponse {
  routes?: Array<{ duration?: string; distanceMeters?: number }>;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function representativeDepartureTime(departureTime?: string, now = new Date()): string | undefined {
  if (!departureTime) return undefined;
  const departure = Date.parse(departureTime);
  if (!Number.isFinite(departure) || departure > now.getTime()) return departureTime;
  const weeksAhead = Math.floor((now.getTime() - departure) / WEEK_MS) + 1;
  return new Date(departure + weeksAhead * WEEK_MS).toISOString();
}

@Injectable()
export class GoogleRoutesAdapter implements RoutesPort {
  private readonly apiKey: string;

  constructor(config: ConfigService) {
    this.apiKey = config.getOrThrow<string>('GOOGLE_MAPS_API_KEY');
  }

  async transit(input: TransitRouteInput): Promise<TransitRouteEstimate | null> {
    const departureTime = representativeDepartureTime(input.departureTime);
    if (!input.travelMode && !input.fallbackTravelModes?.length) {
      const modes = ['walking', 'public_transit', 'car'] as const;
      const results = await Promise.allSettled(modes.map(async (mode) => {
        const route = await this.computeRoute(input, mode === 'walking' ? 'WALK' : mode === 'car' ? 'DRIVE' : 'TRANSIT', mode === 'public_transit' ? departureTime : undefined);
        const seconds = Number.parseFloat(route?.duration?.replace('s', '') ?? '');
        if (!Number.isFinite(seconds) || seconds < 0) return null;
        const durationMinutes = Math.max(1, Math.ceil(seconds / 60));
        if (mode === 'walking' && input.maxFallbackWalkingMinutes !== undefined && durationMinutes > input.maxFallbackWalkingMinutes) return null;
        return { durationMinutes, distanceMeters: route?.distanceMeters ?? null, travelMode: mode, isFallback: false };
      }));
      input.signal?.throwIfAborted();
      const available = results.flatMap((result) => result.status === 'fulfilled' && result.value ? [result.value] : []);
      if (!available.length && results.every((result) => result.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason;
      return available.sort((a, b) => a.durationMinutes - b.durationMinutes)[0] ?? null;
    }
    const modes: Array<{ api: 'TRANSIT' | 'WALK' | 'DRIVE'; domain: RouteTravelMode }> = [
      { api: input.travelMode === 'walking' ? 'WALK' : input.travelMode === 'car' ? 'DRIVE' : 'TRANSIT', domain: input.travelMode ?? 'public_transit' },
      ...(input.fallbackTravelModes ?? []).map((mode) => mode === 'car'
        ? { api: 'DRIVE' as const, domain: mode }
        : { api: 'WALK' as const, domain: mode }),
    ];

    for (const [index, mode] of modes.entries()) {
      const route = await this.computeRoute(input, mode.api, mode.api === 'TRANSIT' ? departureTime : undefined);
      if (!route?.duration) continue;
      const seconds = Number.parseFloat(route.duration.replace('s', ''));
      if (!Number.isFinite(seconds) || seconds < 0) continue;
      const durationMinutes = Math.max(1, Math.ceil(seconds / 60));
      if (mode.domain === 'walking'
        && input.maxFallbackWalkingMinutes !== undefined
        && durationMinutes > input.maxFallbackWalkingMinutes) continue;
      return {
        durationMinutes,
        distanceMeters: route.distanceMeters ?? null,
        travelMode: mode.domain,
        isFallback: index > 0,
      };
    }
    return null;
  }

  private async computeRoute(
    input: TransitRouteInput,
    travelMode: 'TRANSIT' | 'WALK' | 'DRIVE',
    departureTime?: string,
  ): Promise<NonNullable<GoogleRoutesResponse['routes']>[number] | null> {
    tracePlanner('route.api_request', { originGooglePlaceId: input.originGooglePlaceId, destinationGooglePlaceId: input.destinationGooglePlaceId, travelMode, requestedDepartureTime: input.departureTime, effectiveDepartureTime: departureTime ?? null });
    const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': this.apiKey,
        'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
      },
      body: JSON.stringify({
        origin: { placeId: input.originGooglePlaceId },
        destination: { placeId: input.destinationGooglePlaceId },
        travelMode,
        languageCode: 'ko',
        units: 'METRIC',
        ...(departureTime ? { departureTime } : {}),
      }),
      signal: AbortSignal.any([AbortSignal.timeout(8_000), ...(input.signal ? [input.signal] : [])]),
    });
    tracePlanner('route.api_status', { status: response.status });
    if (!response.ok) throw new ServiceUnavailableException(`Google Routes request failed (${response.status})`);
    const body = await response.json() as GoogleRoutesResponse;
    return body.routes?.[0] ?? null;
  }
}
