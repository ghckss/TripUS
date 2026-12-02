import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVisitVerification1794787200000 implements MigrationInterface {
  name = 'AddVisitVerification1794787200000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "itinerary_items" ADD "verification" jsonb');
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "itinerary_items" DROP COLUMN "verification"');
  }
}
