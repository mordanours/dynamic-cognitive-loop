import { EdgeRelationType } from '../api';

export interface RelationMeta {
  value: EdgeRelationType;
  label: string;
  shortLabel: string;
  hint: string;
  chipClass: string;
  underlineClass: string;
  canvasColorKey: 'mind' | 'leaf' | 'clay' | 'sun';
}

export const RELATION_META: Record<EdgeRelationType, RelationMeta> = {
  formula_def: {
    value: 'formula_def',
    label: '公式 / 符号解释',
    shortLabel: '公式解释',
    hint: '该公式或符号在目标卡片中有详细推导与含义说明',
    chipClass: 'chip-mind',
    underlineClass: 'border-mind-600/85 hover:bg-mind-50/80',
    canvasColorKey: 'mind',
  },
  explains: {
    value: 'explains',
    label: '概念 / 原理解释',
    shortLabel: '原理解释',
    hint: '目标卡片深入解释了此处提及的概念或机制',
    chipClass: 'chip-mind',
    underlineClass: 'border-mind-500/80 hover:bg-mind-50/80',
    canvasColorKey: 'mind',
  },
  same_concept: {
    value: 'same_concept',
    label: '同源概念',
    shortLabel: '同源概念',
    hint: '两张卡片从不同角度阐述同一核心思想',
    chipClass: 'chip-clay',
    underlineClass: 'border-clay-500/85 hover:bg-clay-50/80',
    canvasColorKey: 'clay',
  },
  extends: {
    value: 'extends',
    label: '类属 / 延伸',
    shortLabel: '类属延伸',
    hint: '上位/下位类属关系或进一步的方法论拓展',
    chipClass: 'chip-leaf',
    underlineClass: 'border-leaf-600/80 hover:bg-leaf-50/80',
    canvasColorKey: 'leaf',
  },
  supports: {
    value: 'supports',
    label: '决策依据',
    shortLabel: '决策依据',
    hint: '底层原理支撑或推导出这条决策纪律',
    chipClass: 'chip-leaf',
    underlineClass: 'border-leaf-500/80 hover:bg-leaf-50/80',
    canvasColorKey: 'leaf',
  },
  contrasts: {
    value: 'contrasts',
    label: '对比 / 反例边界',
    shortLabel: '边界对比',
    hint: '形成对照、适用边界或反例警示',
    chipClass: 'chip-sun',
    underlineClass: 'border-sun-600/85 hover:bg-sun-50/80',
    canvasColorKey: 'sun',
  },
  summarizes: {
    value: 'summarizes',
    label: '收录自原卡片',
    shortLabel: '原卡直达',
    hint: '总结卡片中原文保留的源卡片，点击直达原卡',
    chipClass: 'chip-sun',
    underlineClass: 'border-sun-600/85 hover:bg-sun-50/80',
    canvasColorKey: 'sun',
  },
};

export const USER_SELECTABLE_RELATIONS: RelationMeta[] = [
  RELATION_META.formula_def,
  RELATION_META.explains,
  RELATION_META.same_concept,
  RELATION_META.extends,
  RELATION_META.supports,
  RELATION_META.contrasts,
];

export function getRelationMeta(type?: string): RelationMeta {
  if (type && type in RELATION_META) {
    return RELATION_META[type as EdgeRelationType];
  }
  return RELATION_META.explains;
}
