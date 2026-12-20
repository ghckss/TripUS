import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import type { IdentityPort } from '../../identity/domain/identity.port';
import { TripEntity } from '../../trips/domain/entities/trip.entity';
import {
  PlacePreference,
  PlaceTag,
  SavedPlaceEntity,
} from '../domain/entities/saved-place.entity';
import { SavePlaceStatus } from './dto/saved-place-response.dto';
import { PlacesService } from './places.service';
import type { PlaceSearchPort } from '../domain/place-search.port';

const userId = '00000000-0000-4000-8000-000000000001';
const tripId = '10000000-0000-4000-8000-000000000001';

function createService() {
  const places = {
    create: vi.fn((value: Partial<SavedPlaceEntity>) => value as SavedPlaceEntity),
    find: vi.fn(),
    findBy: vi.fn(),
    findOneBy: vi.fn(),
    remove: vi.fn(),
    save: vi.fn(),
  };
  const trips = { findOneBy: vi.fn() };
  const identity: IdentityPort = { getCurrentUserId: () => userId };
  const placeSearchSearch = vi.fn<PlaceSearchPort['search']>();
  const placeSearchGetCoordinates = vi.fn<PlaceSearchPort['getCoordinates']>();
  const placeSearchGetPhoto = vi.fn<PlaceSearchPort['getPhoto']>();
  const placeSearch: PlaceSearchPort = {
    search: placeSearchSearch,
    getCoordinates: placeSearchGetCoordinates,
    getPhoto: placeSearchGetPhoto,
  };
  return {
    places,
    placeSearchSearch,
    placeSearchGetCoordinates,
    placeSearchGetPhoto,
    trips,
    service: new PlacesService(
      places as unknown as Repository<SavedPlaceEntity>,
      trips as unknown as Repository<TripEntity>,
      identity,
      placeSearch,
    ),
  };
}

describe('PlacesService', () => {
  it('passes a complete viewport to place search and keeps the existing unbounded search', async () => {
    const { trips, placeSearchSearch, service } = createService();
    trips.findOneBy.mockResolvedValue({ id: tripId, destination: '대한민국', active: true });
    placeSearchSearch.mockResolvedValue([]);
    const bounds = { north: 38, south: 37, east: 128, west: 126 };
    await service.search(tripId, '카페', bounds);
    expect(placeSearchSearch).toHaveBeenLastCalledWith('카페', '대한민국', bounds);
    await service.search(tripId, '카페');
    expect(placeSearchSearch).toHaveBeenLastCalledWith('카페', '대한민국');
  });

  it.each([
    { north: 38 }, { north: 36, south: 37, east: 128, west: 126 },
    { north: 91, south: 37, east: 128, west: 126 },
    { north: 38, south: 37, east: 126, west: 126 },
  ])('rejects invalid or incomplete map bounds %j', async (bounds) => {
    const { trips, placeSearchSearch, service } = createService();
    trips.findOneBy.mockResolvedValue({ id: tripId, destination: '대한민국', active: true });
    await expect(service.search(tripId, '카페', bounds)).rejects.toBeInstanceOf(BadRequestException);
    expect(placeSearchSearch).not.toHaveBeenCalled();
  });

  it('searches a destination before a trip is created', async () => {
    const { placeSearchSearch, service } = createService();
    placeSearchSearch.mockResolvedValue([]);

    await expect(service.searchByDestination('도쿄 호텔', '일본')).resolves.toEqual([]);
    expect(placeSearchSearch).toHaveBeenCalledWith('도쿄 호텔', '일본');
  });

  it('loads city choices for a selected country', async () => {
    const { service } = createService();

    const cities = await service.searchCities('Tokyo', '일본', 'JP');
    expect(cities).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '도쿄', address: '일본', primaryType: 'locality' }),
    ]));
  });

  it('shows the country catalog in the default dropdown with localized cities first', async () => {
    const { placeSearchSearch, service } = createService();

    const cities = await service.searchCities('주요 도시', '일본', 'JP');

    expect(cities).toHaveLength(50);
    expect(cities.slice(0, 5).map((city) => city.name)).toEqual(['도쿄', '요코하마', '오사카', '나고야', '삿포로']);
    expect(placeSearchSearch).not.toHaveBeenCalled();
  });

  it('includes Jeju and the last catalog city in the Korean default dropdown without a provider call', async () => {
    const { placeSearchSearch, service } = createService();

    const cities = await service.searchCities('주요 도시', '대한민국', 'KR');

    expect(cities).toHaveLength(50);
    expect(cities).toEqual(expect.arrayContaining([
      expect.objectContaining({
        googlePlaceId: 'catalog:geonames:1846266', name: '제주', address: '대한민국',
        primaryType: 'locality', latitude: 33.50972, longitude: 126.52194,
      }),
      expect.objectContaining({ googlePlaceId: 'catalog:geonames:6621166', name: 'Seogwipo' }),
    ]));
    expect(placeSearchSearch).not.toHaveBeenCalled();
  });

  it.each(['제주', 'Jeju'])('finds Jeju by its Korean or English name: %s', async (query) => {
    const { placeSearchSearch, service } = createService();

    await expect(service.searchCities(query, '대한민국', 'KR')).resolves.toEqual([
      expect.objectContaining({ googlePlaceId: 'catalog:geonames:1846266', name: '제주' }),
    ]);
    expect(placeSearchSearch).not.toHaveBeenCalled();
  });

  it('searches the catalog with a localized city query', async () => {
    const { placeSearchSearch, service } = createService();

    await expect(service.searchCities('도쿄', '일본', 'JP')).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ googlePlaceId: 'catalog:geonames:1850147', name: '도쿄' }),
    ]));
    expect(placeSearchSearch).not.toHaveBeenCalled();
  });

  it('falls back to place discovery when a city is missing from the compact catalog', async () => {
    const { placeSearchSearch, service } = createService();
    placeSearchSearch.mockResolvedValue([{
      googlePlaceId: 'city-google', name: '작은 도시', address: '일본', primaryType: 'locality',
      latitude: 35.67, longitude: 139.65,
    }]);

    await expect(service.searchCities('작은 도시', '일본', 'JP')).resolves.toEqual([
      expect.objectContaining({ googlePlaceId: 'city-google', name: '작은 도시' }),
    ]);
    expect(placeSearchSearch).toHaveBeenCalledWith('작은 도시', '일본');
  });

  it('returns the existing place for a duplicate Google Place ID', async () => {
    const { places, service, trips } = createService();
    trips.findOneBy.mockResolvedValue({ id: tripId });
    places.findOneBy.mockResolvedValue({
      id: '20000000-0000-4000-8000-000000000001',
      tripId,
      googlePlaceId: 'google-place-1',
      name: '서촌 골목',
      address: null,
      tag: PlaceTag.Attraction,
      preference: PlacePreference.MustVisit,
      note: null,
    });

    const result = await service.create(tripId, {
      googlePlaceId: 'google-place-1',
      name: '서촌 골목',
      tag: PlaceTag.Attraction,
      preference: PlacePreference.MustVisit,
    });

    expect(result.status).toBe(SavePlaceStatus.AlreadyExists);
    expect(places.save).not.toHaveBeenCalled();
  });

  it('hides places when the trip is not owned by the current user', async () => {
    const { places, service, trips } = createService();
    trips.findOneBy.mockResolvedValue(null);

    await expect(service.list(tripId)).rejects.toBeInstanceOf(NotFoundException);
    expect(trips.findOneBy).toHaveBeenCalledWith({ id: tripId, ownerId: userId, active: true });
    expect(places.find).not.toHaveBeenCalled();
  });

  it('backfills coordinates for an existing Google place', async () => {
    const { placeSearchGetCoordinates, places, service, trips } = createService();
    const place = {
      id: '20000000-0000-4000-8000-000000000001', tripId, googlePlaceId: 'google-place-1',
      name: '서촌 골목', address: '서울', latitude: null, longitude: null,
      tag: PlaceTag.Attraction, preference: PlacePreference.MustVisit, note: null, isPrimaryLodging: false,
    } as SavedPlaceEntity;
    trips.findOneBy.mockResolvedValue({ id: tripId });
    places.find.mockResolvedValue([place]);
    places.save.mockResolvedValue(place);
    placeSearchGetCoordinates.mockResolvedValue({ latitude: 37.5796, longitude: 126.9718 });

    const result = await service.list(tripId);

    expect(placeSearchGetCoordinates).toHaveBeenCalledWith('google-place-1');
    expect(places.save).toHaveBeenCalledWith(expect.objectContaining({ latitude: 37.5796, longitude: 126.9718 }));
    expect(result[0]).toMatchObject({ latitude: 37.5796, longitude: 126.9718 });
  });

  it('loads a current representative photo only after checking trip ownership', async () => {
    const { placeSearchGetPhoto, places, service, trips } = createService();
    trips.findOneBy.mockResolvedValue({ id: tripId });
    places.findOneBy.mockResolvedValue({
      id: '20000000-0000-4000-8000-000000000001', tripId, googlePlaceId: 'google-place-1',
    });
    placeSearchGetPhoto.mockResolvedValue({
      imageUrl: 'https://example.com/photo.jpg',
      googleMapsUri: 'https://maps.google.com/photo',
      authorNames: ['사진가'],
    });

    await expect(service.photo(tripId, '20000000-0000-4000-8000-000000000001')).resolves.toEqual({
      imageUrl: 'https://example.com/photo.jpg',
      googleMapsUri: 'https://maps.google.com/photo',
      authorNames: ['사진가'],
    });
    expect(placeSearchGetPhoto).toHaveBeenCalledWith('google-place-1');
  });

  it('deletes a saved place only after checking trip ownership', async () => {
    const { places, service, trips } = createService();
    const place = { id: '20000000-0000-4000-8000-000000000001', tripId } as SavedPlaceEntity;
    trips.findOneBy.mockResolvedValue({ id: tripId });
    places.findOneBy.mockResolvedValue(place);

    await service.remove(tripId, place.id);

    expect(trips.findOneBy).toHaveBeenCalledWith({ id: tripId, ownerId: userId, active: true });
    expect(places.remove).toHaveBeenCalledWith(place);
  });

  it('deletes multiple saved places after validating all IDs belong to the trip', async () => {
    const { places, service, trips } = createService();
    const selected = [
      { id: '20000000-0000-4000-8000-000000000001', tripId },
      { id: '20000000-0000-4000-8000-000000000002', tripId },
    ] as SavedPlaceEntity[];
    trips.findOneBy.mockResolvedValue({ id: tripId });
    places.findBy.mockResolvedValue(selected);

    await service.removeMany(tripId, selected.map((place) => place.id));

    expect(places.findBy).toHaveBeenCalledOnce();
    expect(places.remove).toHaveBeenCalledWith(selected);
  });

  it('does not partially delete when a selected place is missing', async () => {
    const { places, service, trips } = createService();
    trips.findOneBy.mockResolvedValue({ id: tripId });
    places.findBy.mockResolvedValue([{ id: '20000000-0000-4000-8000-000000000001', tripId }]);

    await expect(service.removeMany(tripId, [
      '20000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000002',
    ])).rejects.toBeInstanceOf(NotFoundException);
    expect(places.remove).not.toHaveBeenCalled();
  });
});
