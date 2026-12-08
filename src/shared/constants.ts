import type { SupplyType } from './types';

export const SUPPLY_LABELS: Record<SupplyType, string> = {
  medical_kits: 'Medical Kits',
  potable_water: 'Potable Water',
  food_rations: 'Food Rations',
  generators: 'Generators',
  shelter_kits: 'Shelter Kits',
};

export const SUPPLY_OPTIONS: Array<{ value: SupplyType; label: string }> = [
  { value: 'potable_water', label: SUPPLY_LABELS.potable_water },
  { value: 'medical_kits', label: SUPPLY_LABELS.medical_kits },
  { value: 'food_rations', label: SUPPLY_LABELS.food_rations },
  { value: 'generators', label: SUPPLY_LABELS.generators },
  { value: 'shelter_kits', label: SUPPLY_LABELS.shelter_kits },
];
