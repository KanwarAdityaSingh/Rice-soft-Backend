import Joi from 'joi';
import { ValidationError } from './errors';
import { BAG_TYPE_VALUES } from '../constants/bag-types';
import { HSN_CODES } from '../constants/hsn-codes';
import { SALES_SAUDA_TYPES } from '../constants/sales-sauda-types';
import {
  BASMATI_VARIANT_VALUES,
  NON_BASMATI_VARIANT_VALUES,
  RICE_CATEGORY_VALUES,
} from '../constants/rice-categories';
import {
  SALESMAN_COMMISSION_TYPES,
} from '../constants/salesman-commission-types';
import { E_WAY_BILL_CANCEL_REASONS } from '../constants/e-way-bill';
import { normalizeDriverDobForSurepass } from './driver-license';

export const validate = <T>(schema: Joi.Schema, data: any): T => {
  const { error, value } = schema.validate(data, { abortEarly: false });
  
  if (error) {
    const errors = error.details.map((detail) => detail.message).join(', ');
    throw new ValidationError(errors);
  }
  
  return value as T;
};

// User validation schemas
export const loginSchema = Joi.object({
  username: Joi.string().required().min(3).max(100),
  password: Joi.string().required().min(6),
});

export const changePasswordSchema = Joi.object({
  old_password: Joi.string().required(),
  new_password: Joi.string().required().min(6).max(100),
});

// OTP login schemas
// Accept Indian numbers: either 10 digits or 12 digits starting with 91, optional separators are removed client-side
const phoneSchema = Joi.string()
  .required()
  .custom((value, helpers) => {
    const digits = value.replace(/\D/g, '');
    if ((digits.startsWith('91') && digits.length === 12) || digits.length === 10) {
      return value;
    }
    return helpers.error('string.pattern.base', { name: 'phone' });
  }, 'Indian phone validation');

export const requestOtpSchema = Joi.object({
  phone: phoneSchema,
});

export const verifyOtpSchema = Joi.object({
  phone: phoneSchema,
  otp: Joi.string().required().pattern(/^[0-9]{6}$/),
});

export const createUserSchema = Joi.object({
  username: Joi.string().required().min(3).max(100),
  email: Joi.string().optional().allow(null, '').email(),
  password: Joi.string().required().min(6).max(100),
  full_name: Joi.string().required().min(2).max(255),
  phone: Joi.string().optional().allow(null, '').max(20),
  user_type: Joi.string().optional().valid('admin', 'vendor', 'salesman', 'broker', 'custom'),
  is_active: Joi.boolean().optional(),
});

export const updateUserSchema = Joi.object({
  username: Joi.string().optional().min(3).max(100),
  email: Joi.string().optional().email(),
  password: Joi.string().optional().min(6).max(100),
  full_name: Joi.string().optional().min(2).max(255),
  phone: Joi.string().optional().allow(null, '').max(20),
  user_type: Joi.string().optional().valid('admin', 'vendor', 'salesman', 'broker', 'custom'),
  is_active: Joi.boolean().optional(),
}).min(1);

// UUID validation
export const uuidSchema = Joi.string().uuid();

// Address validation schema (reusable)
export const addressSchema = Joi.object({
  street: Joi.string().required().max(255),
  city: Joi.string().required().max(100),
  state: Joi.string().required().max(100),
  pincode: Joi.string().optional().allow('', null).max(10),
  country: Joi.string().required().max(100),
});

// Business details validation schema (reusable - for vendors, etc.)
const businessDetailsSchema = Joi.object({
  pan_number: Joi.string().optional().allow(null, '').length(10),
  gst_number: Joi.string().optional().allow(null, '').length(15),
  registration_number: Joi.string().optional().allow(null, '').max(50),
  business_type: Joi.string().optional().valid('individual', 'partnership', 'company', 'llp'),
});

const vendorAadharSchema = Joi.string()
  .optional()
  .allow(null, '')
  .length(12)
  .pattern(/^[0-9]{12}$/);

function validateVendorRegistrationFields(
  value: {
    registration_type?: string;
    business_details?: { pan_number?: string; gst_number?: string };
    aadhar_number?: string;
  },
  helpers: Joi.CustomHelpers
) {
  const registrationType = value.registration_type;
  if (!registrationType) {
    return value;
  }

  const hasPan = Boolean(value.business_details?.pan_number?.trim());
  const hasGst = Boolean(value.business_details?.gst_number?.trim());
  const hasAadhar = Boolean(value.aadhar_number?.trim());

  if (registrationType === 'registered' && !hasPan && !hasGst) {
    return helpers.error('custom.vendorGstOrPanRequired');
  }

  if (registrationType === 'unregistered' && !hasAadhar) {
    return helpers.error('custom.vendorAadharRequired');
  }

  return value;
}

// Business details validation schema for brokers
// - Individual: requires PAN or Aadhaar
// - Company: requires GST number
const brokerBusinessDetailsSchema = Joi.object({
  pan_number: Joi.string().optional().allow(null, '').length(10).uppercase(),
  aadhaar_number: Joi.string().optional().allow(null, '').pattern(/^[2-9]{1}[0-9]{11}$/).custom((value, helpers) => {
    // Remove spaces if present
    if (value) {
      const cleaned = value.replace(/\s/g, '');
      if (cleaned.length !== 12) {
        return helpers.error('string.length');
      }
      return cleaned;
    }
    return value;
  }, 'Aadhaar number validation'),
  gst_number: Joi.string().optional().allow(null, '').length(15).uppercase(),
  business_type: Joi.string().required().valid('individual', 'company'),
}).custom((value, helpers) => {
  const businessType = value.business_type;
  const hasPAN = value.pan_number && value.pan_number.trim() !== '';
  const hasAadhaar = value.aadhaar_number && value.aadhaar_number.trim() !== '';
  const hasGST = value.gst_number && value.gst_number.trim() !== '';
  
  // For individual brokers: require PAN or Aadhaar
  if (businessType === 'individual') {
    if (!hasPAN && !hasAadhaar) {
      return helpers.error('custom.panOrAadhaarRequired');
    }
  }
  
  // For company brokers: require GST
  if (businessType === 'company') {
    if (!hasGST) {
      return helpers.error('custom.gstRequired');
    }
  }
  
  return value;
}).messages({
  'custom.panOrAadhaarRequired': 'Either PAN number or Aadhaar number must be provided for individual brokers',
  'custom.gstRequired': 'GST number is required for company brokers'
});

// Bank details validation schema (reusable)
const bankDetailsSchema = Joi.object({
  account_holder_name: Joi.string().optional().allow(null, '').max(255),
  account_number: Joi.string().optional().allow(null, '').max(50),
  ifsc_code: Joi.string().optional().allow(null, '').length(11),
  bank_name: Joi.string().optional().allow(null, '').max(255),
  branch: Joi.string().optional().allow(null, '').max(255),
});

// Vendor validation schemas
/** Stricter bank_details when verify_bank is true (create/update vendor / quick create). */
export const bankDetailsForVerifySchema = Joi.object({
  account_holder_name: Joi.string().required().min(2).max(255),
  account_number: Joi.string().required().min(9).max(50),
  ifsc_code: Joi.string().required().length(11),
  bank_name: Joi.string().optional().allow(null, '').max(255),
  branch: Joi.string().optional().allow(null, '').max(255),
});

const surepassVerificationSnapshotSchema = Joi.object({
  provider: Joi.string().valid('surepass').optional(),
  verified_at: Joi.string().optional(),
  raw: Joi.any().optional(),
  mapped: Joi.any().optional(),
}).unknown(true);

const surepassSnapshotByKeySchema = Joi.object()
  .pattern(Joi.string(), surepassVerificationSnapshotSchema)
  .optional();

/** Partial KYC snapshots merged into entity JSONB on create/update. */
export const kycVerificationDetailsSchema = Joi.object({
  pan: surepassVerificationSnapshotSchema.optional(),
  pan_comprehensive: surepassVerificationSnapshotSchema.optional(),
  pan_contact: surepassVerificationSnapshotSchema.optional(),
  gst: surepassVerificationSnapshotSchema.optional(),
  gst_advanced: surepassVerificationSnapshotSchema.optional(),
  gstin_by_pan: surepassVerificationSnapshotSchema.optional(),
  aadhaar: surepassVerificationSnapshotSchema.optional(),
  bank: surepassVerificationSnapshotSchema.optional(),
  driving_license: surepassVerificationSnapshotSchema.optional(),
  emails: surepassSnapshotByKeySchema,
  mobiles: surepassSnapshotByKeySchema,
  telecom_hlr: surepassSnapshotByKeySchema,
}).optional();

/** Same KYC patch with required bank snapshot (verify_bank quick-create). */
export const kycVerificationDetailsWithRequiredBankSchema =
  kycVerificationDetailsSchema.keys({
    bank: surepassVerificationSnapshotSchema.required(),
  });

export const vehicleVerificationDetailsSchema = Joi.object({
  rc: surepassVerificationSnapshotSchema.optional(),
  rc_full: surepassVerificationSnapshotSchema.optional(),
  rc_challan: surepassVerificationSnapshotSchema.optional(),
}).optional();

// Salesman / Salesperson Master validation schemas
const salesmanAadharSchema = Joi.string()
  .optional()
  .allow(null, '')
  .length(12)
  .pattern(/^[0-9]{12}$/);

const salesmanPanSchema = Joi.string()
  .optional()
  .allow(null, '')
  .length(10)
  .uppercase()
  .pattern(/^[A-Z]{5}[0-9]{4}[A-Z]$/);

export const createSalesmanSchema = Joi.object({
  name: Joi.string().required().min(2).max(255),
  phone: Joi.string().required().max(20),
  alternate_phone: Joi.string().optional().allow(null, '').max(20),
  email: Joi.string().optional().allow(null, '').email(),
  date_of_birth: Joi.string().optional().allow(null, '').isoDate(),
  date_of_joining: Joi.string().optional().allow(null, '').isoDate(),
  designation: Joi.string().optional().allow(null, '').max(100),
  aadhar_number: salesmanAadharSchema,
  pan_number: salesmanPanSchema,
  address: addressSchema.optional(),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  kyc_verification_details: kycVerificationDetailsSchema,
  salary_type: Joi.string().optional().allow(null).valid('monthly'),
  basic_salary: Joi.number().optional().allow(null).min(0),
  salary_effective_from: Joi.string().optional().allow(null, '').isoDate(),
  commission_types: Joi.array()
    .items(Joi.string().valid(...SALESMAN_COMMISSION_TYPES))
    .unique()
    .optional(),
  assigned_areas: Joi.array()
    .items(
      Joi.object({
        state: Joi.string().optional().allow(null, '').max(100),
        district: Joi.string().optional().allow(null, '').max(100),
        city: Joi.string().optional().allow(null, '').max(100),
        territory: Joi.string().optional().allow(null, '').max(150),
      }).or('state', 'district', 'city', 'territory')
    )
    .optional(),
  allocated_sales_party_ids: Joi.array().items(Joi.string().uuid()).unique().optional(),
  is_active: Joi.boolean().optional(),
});

export const updateSalesmanSchema = Joi.object({
  name: Joi.string().optional().min(2).max(255),
  phone: Joi.string().optional().max(20),
  alternate_phone: Joi.string().optional().allow(null, '').max(20),
  email: Joi.string().optional().allow(null, '').email(),
  date_of_birth: Joi.string().optional().allow(null, '').isoDate(),
  date_of_joining: Joi.string().optional().allow(null, '').isoDate(),
  designation: Joi.string().optional().allow(null, '').max(100),
  aadhar_number: salesmanAadharSchema,
  pan_number: salesmanPanSchema,
  address: addressSchema.optional(),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  kyc_verification_details: kycVerificationDetailsSchema,
  salary_type: Joi.string().optional().allow(null).valid('monthly'),
  basic_salary: Joi.number().optional().allow(null).min(0),
  salary_effective_from: Joi.string().optional().allow(null, '').isoDate(),
  commission_types: Joi.array()
    .items(Joi.string().valid(...SALESMAN_COMMISSION_TYPES))
    .unique()
    .optional(),
  assigned_areas: Joi.array()
    .items(
      Joi.object({
        state: Joi.string().optional().allow(null, '').max(100),
        district: Joi.string().optional().allow(null, '').max(100),
        city: Joi.string().optional().allow(null, '').max(100),
        territory: Joi.string().optional().allow(null, '').max(150),
      }).or('state', 'district', 'city', 'territory')
    )
    .optional(),
  allocated_sales_party_ids: Joi.array().items(Joi.string().uuid()).unique().optional(),
  is_active: Joi.boolean().optional(),
}).min(1);

export const resignSalesmanSchema = Joi.object({
  date_of_resignation: Joi.string().required().isoDate(),
  resignation_reason: Joi.string().optional().allow(null, '').trim().max(2000),
});

export const reinstateSalesmanSchema = Joi.object({}).optional();

export const createVendorSchema = Joi.object({
  business_name: Joi.string().required().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).required().min(1),
  address: addressSchema.required(),
  business_details: businessDetailsSchema.required(),
  aadhar_number: vendorAadharSchema,
  registration_type: Joi.string().required().valid('registered', 'unregistered'),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  type: Joi.string().required().valid('purchaser', 'seller', 'both'),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
  kyc_verification_details: kycVerificationDetailsSchema,
})
  .custom(validateVendorRegistrationFields)
  .messages({
    'custom.vendorGstOrPanRequired':
      'Registered vendors require GST or PAN in business_details',
    'custom.vendorAadharRequired': 'Unregistered vendors require aadhar_number',
  });

export const updateVendorSchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).optional().min(1),
  address: addressSchema.optional(),
  business_details: businessDetailsSchema.optional(),
  aadhar_number: vendorAadharSchema,
  registration_type: Joi.string().optional().valid('registered', 'unregistered'),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  type: Joi.string().optional().valid('purchaser', 'seller', 'both'),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
  kyc_verification_details: kycVerificationDetailsSchema,
})
  .min(1);

const salesPartyCustomerTypeSchema = Joi.string()
  .valid('individual', 'small_retailer', 'cash_customer');

function validateSalesPartyRegistrationFields(
  value: {
    registration_type?: string;
    customer_type?: string | null;
    business_details?: { pan_number?: string; gst_number?: string };
    aadhar_number?: string;
  },
  helpers: Joi.CustomHelpers
) {
  const registrationType = value.registration_type;
  if (!registrationType) {
    return value;
  }

  // Retail: no GST/PAN/Aadhaar; customer_type required on create via Joi.when.
  if (registrationType === 'retail') {
    return value;
  }

  if (value.customer_type) {
    return helpers.error('custom.salesPartyCustomerTypeNotAllowed');
  }

  const hasPan = Boolean(value.business_details?.pan_number?.trim());
  const hasGst = Boolean(value.business_details?.gst_number?.trim());
  const hasAadhar = Boolean(value.aadhar_number?.trim());

  if (registrationType === 'registered' && !hasPan && !hasGst) {
    return helpers.error('custom.salesPartyGstOrPanRequired');
  }

  if (registrationType === 'unregistered' && !hasAadhar) {
    return helpers.error('custom.salesPartyAadharRequired');
  }

  return value;
}

const salesPartyRegistrationMessages = {
  'custom.salesPartyGstOrPanRequired':
    'Registered sales parties require GST or PAN in business_details',
  'custom.salesPartyAadharRequired': 'Unregistered sales parties require aadhar_number',
  'custom.salesPartyCustomerTypeNotAllowed':
    'customer_type is only allowed when registration_type is retail',
};

// Sales Party validation schemas (no type — sales parties are always buyers)
export const createSalesPartySchema = Joi.object({
  business_name: Joi.string().required().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).required().min(1),
  address: addressSchema.required(),
  business_details: businessDetailsSchema.required(),
  aadhar_number: vendorAadharSchema,
  registration_type: Joi.string().required().valid('registered', 'unregistered', 'retail'),
  customer_type: Joi.when('registration_type', {
    is: 'retail',
    then: salesPartyCustomerTypeSchema.required(),
    otherwise: salesPartyCustomerTypeSchema.optional().allow(null),
  }),
  bank_details: bankDetailsSchema.optional(),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
  kyc_verification_details: kycVerificationDetailsSchema,
})
  .custom(validateSalesPartyRegistrationFields)
  .messages(salesPartyRegistrationMessages);

export const updateSalesPartySchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).optional().min(1),
  address: addressSchema.optional(),
  business_details: businessDetailsSchema.optional(),
  aadhar_number: vendorAadharSchema,
  registration_type: Joi.string().optional().valid('registered', 'unregistered', 'retail'),
  customer_type: salesPartyCustomerTypeSchema.optional().allow(null),
  bank_details: bankDetailsSchema.optional(),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
  kyc_verification_details: kycVerificationDetailsSchema,
})
  .custom(validateSalesPartyRegistrationFields)
  .messages(salesPartyRegistrationMessages)
  .min(1);

// Broker details validation schema
const brokerDetailsSchema = Joi.object({
  commission_rate: Joi.number().optional().min(0).max(100),
  specialization: Joi.string().optional().allow(null, '').max(255),
  experience_years: Joi.string().optional().allow(null, '').max(100),
});

// Broker validation schemas
export const createBrokerSchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255).allow(null, ''),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).required().min(1),
  address: addressSchema.required(),
  business_details: brokerBusinessDetailsSchema.required(),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  broker_details: brokerDetailsSchema.optional(),
  type: Joi.string().required().valid('purchase', 'sale', 'both'),
  is_active: Joi.boolean().optional(),
  kyc_verification_details: kycVerificationDetailsSchema,
});

/** Query for GET /brokers/:brokerId/brokerage-commission-summary */
export const brokerBrokerageCommissionSummaryQuerySchema = Joi.object({
  godown_id: Joi.string().optional().empty(['', null]).uuid(),
  /** Defaults to completed in DAO when omitted (payable purchase brokerage). */
  status: Joi.string().optional().empty(['', null]).valid('draft', 'active', 'completed', 'cancelled'),
  from_date: Joi.string().optional().empty(['', null]).isoDate(),
  to_date: Joi.string().optional().empty(['', null]).isoDate(),
});

export const updateBrokerSchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255).allow(null, ''),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).optional().min(1),
  address: addressSchema.optional(),
  business_details: brokerBusinessDetailsSchema.optional(),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  broker_details: brokerDetailsSchema.optional(),
  type: Joi.string().optional().valid('purchase', 'sale', 'both'),
  is_active: Joi.boolean().optional(),
  kyc_verification_details: kycVerificationDetailsSchema,
}).min(1);

// Lead validation schemas
export const createLeadSchema = Joi.object({
  company_name: Joi.string().required().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).required().min(1),
  address: addressSchema.optional(),
  business_details: Joi.object({
    pan_number: Joi.string().optional().allow(null, '').length(10),
    gst_number: Joi.string().optional().allow(null, '').length(15),
    business_type: Joi.string().optional().valid('individual', 'partnership', 'company', 'llp').allow(null, ''),
    industry: Joi.string().optional().max(100).allow(null, ''),
    company_size: Joi.string().optional().max(50).allow(null, ''),
    annual_revenue: Joi.number().optional().min(0).allow(null),
  }).optional().unknown(true),
  is_existing_customer: Joi.boolean().optional(),
  lead_status: Joi.string().optional().valid('new', 'contacted', 'engaged', 'converted', 'rejected'),
  customer_status: Joi.string().optional().max(100),
  assigned_to: Joi.string().optional().uuid().allow(null, ''),
  broker_id: Joi.string().optional().uuid().allow(null, ''),
  rice_code_id: Joi.string().optional().uuid().allow(null, ''),
  rice_type: Joi.string().optional().valid('basmati', 'non_basmati', 'parboiled', 'raw', 'raw_basmati', 'steam_basmati', 'white_sella', 'golden_sella').allow(null, ''),
  notes: Joi.string().optional().max(1000),
  priority: Joi.string().optional().valid('low', 'medium', 'high', 'urgent'),
  source: Joi.string().optional().max(100),
  estimated_value: Joi.number().optional().min(0),
  expected_close_date: Joi.date().optional(),
  salesman_latitude: Joi.number().optional().allow(null, '').precision(8),
  salesman_longitude: Joi.number().optional().allow(null, '').precision(8),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
});

export const updateLeadSchema = Joi.object({
  company_name: Joi.string().optional().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).optional().min(1),
  address: addressSchema.optional().allow(null),
  business_details: Joi.object({
    pan_number: Joi.string().optional().length(10).allow(null, ''),
    gst_number: Joi.string().optional().length(15).allow(null, ''),
    business_type: Joi.string().optional().valid('individual', 'partnership', 'company', 'llp').allow(null, ''),
    industry: Joi.string().optional().max(100).allow(null, ''),
    company_size: Joi.string().optional().max(50).allow(null, ''),
    annual_revenue: Joi.number().optional().min(0).allow(null),
  }).optional().allow(null).unknown(true),
  is_existing_customer: Joi.boolean().optional(),
  lead_status: Joi.string().optional().valid('new', 'contacted', 'engaged', 'converted', 'rejected'),
  customer_status: Joi.string().optional().allow(null, '').max(100),
  assigned_to: Joi.alternatives().try(
    Joi.string().uuid(),
    Joi.valid(null, '')
  ).optional(),
  broker_id: Joi.alternatives().try(
    Joi.string().uuid(),
    Joi.valid(null, '')
  ).optional(),
  rice_code_id: Joi.string().optional().uuid().allow(null, ''),
  rice_type: Joi.string().optional().valid('basmati', 'non_basmati', 'parboiled', 'raw', 'raw_basmati', 'steam_basmati', 'white_sella', 'golden_sella').allow(null, ''),
  notes: Joi.string().optional().allow(null, '').max(1000),
  priority: Joi.string().optional().valid('low', 'medium', 'high', 'urgent'),
  source: Joi.string().optional().allow(null, '').max(100),
  estimated_value: Joi.number().optional().allow(null).min(0),
  expected_close_date: Joi.date().optional().allow(null),
  revenue: Joi.number().optional().allow(null).min(0),
  salesman_latitude: Joi.number().optional().allow(null).precision(8),
  salesman_longitude: Joi.number().optional().allow(null).precision(8),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
}).min(1);

// Lead Event validation schemas
export const createLeadEventSchema = Joi.object({
  lead_id: Joi.string().required().uuid(),
  event_type: Joi.string().required().max(50),
  event_description: Joi.string().optional().max(500),
  metadata: Joi.object().optional(),
});

// Conversion validation schemas
export const createConversionSchema = Joi.object({
  lead_id: Joi.string().required().uuid(),
  vendor_id: Joi.string().required().uuid(),
  broker_id: Joi.string().optional().uuid(),
  conversion_value: Joi.number().optional().min(0),
  commission_rate: Joi.number().optional().min(0).max(100),
  commission_amount: Joi.number().optional().min(0),
  notes: Joi.string().optional().max(1000),
});

export const updateConversionSchema = Joi.object({
  conversion_value: Joi.number().optional().min(0),
  commission_rate: Joi.number().optional().min(0).max(100),
  commission_amount: Joi.number().optional().min(0),
  notes: Joi.string().optional().max(1000),
}).min(1);

export const convertLeadToVendorSchema = Joi.object({
  lead_id: Joi.string().required().uuid(),
  broker_id: Joi.string().optional().uuid().allow(null),
  conversion_value: Joi.number().optional().min(0),
  commission_rate: Joi.number().optional().min(0).max(100),
  notes: Joi.string().optional().allow(null, '').max(1000),
});

// Rice code validation schemas
export const createRiceCodeSchema = Joi.object({
  rice_code_name: Joi.string().required().min(1).max(255),
  category: Joi.string()
    .required()
    .valid(...RICE_CATEGORY_VALUES),
  variants: Joi.array()
    .items(
      Joi.string().valid(...BASMATI_VARIANT_VALUES, ...NON_BASMATI_VARIANT_VALUES)
    )
    .min(1)
    .required(),
  created_by: Joi.string().optional().uuid(),
});

export const updateRiceCodeSchema = Joi.object({
  rice_code_name: Joi.string().optional().min(1).max(255),
  category: Joi.string()
    .optional()
    .valid(...RICE_CATEGORY_VALUES),
  variants: Joi.array()
    .items(
      Joi.string().valid(...BASMATI_VARIANT_VALUES, ...NON_BASMATI_VARIANT_VALUES)
    )
    .min(1)
    .optional(),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const createRiceLengthSchema = Joi.object({
  name: Joi.string().required().trim().min(1).max(255),
  is_active: Joi.boolean().optional(),
  created_by: Joi.string().optional().uuid(),
});

export const updateRiceLengthSchema = Joi.object({
  name: Joi.string().optional().trim().min(1).max(255),
  is_active: Joi.boolean().optional(),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Custom user permissions schema
const crudPermSchema = Joi.object({
  create: Joi.boolean().required(),
  read: Joi.boolean().required(),
  update: Joi.boolean().required(),
  delete: Joi.boolean().required(),
});

export const updateCustomPermissionsSchema = Joi.object({
  salesman: crudPermSchema.optional(),
  broker: crudPermSchema.optional(),
  vendor: crudPermSchema.optional(),
  leads: crudPermSchema.optional(),
  riceCode: crudPermSchema.optional(),
}).min(1);

// Transporter validation schemas
export const createTransporterSchema = Joi.object({
  business_name: Joi.string().required().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).optional().default([]),
  address: addressSchema.required(),
  gst_number: Joi.string().optional().allow(null, '').length(15),
  pan_number: Joi.string().optional().allow(null, '').length(10).uppercase(),
  aadhar_number: Joi.string().optional().allow(null, '').length(12).pattern(/^[0-9]{12}$/),
  transport_type: Joi.string().required().valid('registered', 'unregistered', 'individual'),
  vehicle_numbers: Joi.array().items(Joi.string().max(50)).optional(),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  created_by: Joi.string().optional().uuid(),
  kyc_verification_details: kycVerificationDetailsSchema,
});

export const updateTransporterSchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255),
  contact_persons: Joi.array().items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional()
    })
  ).optional().min(1),
  address: addressSchema.optional(),
  gst_number: Joi.string().optional().allow(null, '').length(15),
  pan_number: Joi.string().optional().allow(null, '').length(10).uppercase(),
  aadhar_number: Joi.string().optional().allow(null, '').length(12).pattern(/^[0-9]{12}$/),
  transport_type: Joi.string().optional().valid('registered', 'unregistered', 'individual'),
  vehicle_numbers: Joi.array().items(Joi.string().max(50)).optional(),
  bank_details: Joi.when('verify_bank', {
    is: true,
    then: bankDetailsForVerifySchema.required(),
    otherwise: bankDetailsSchema.optional(),
  }),
  verify_bank: Joi.boolean().optional(),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  updated_by: Joi.string().optional().uuid(),
  kyc_verification_details: kycVerificationDetailsSchema,
}).min(1);

const saudaParamSpec = Joi.string().optional().allow(null, '').max(2000);
export const saudaParametersSchema = Joi.object({
  whiteness: saudaParamSpec,
  average_grain_length: saudaParamSpec,
}).optional();

export const createSaudaSchema = Joi.object({
  sauda_type: Joi.string().required().valid('exgodown', 'for'),
  rice_category: Joi.string()
    .required()
    .valid(...RICE_CATEGORY_VALUES),
  rice_type: Joi.string()
    .required()
    .when('rice_category', {
      is: 'basmati',
      then: Joi.valid(...BASMATI_VARIANT_VALUES),
      otherwise: Joi.valid(...NON_BASMATI_VARIANT_VALUES),
    }),
  rice_length_id: Joi.string().optional().uuid().allow(null),
  rice_code_id: Joi.string().optional().uuid().allow(null),
  rate: Joi.number().required().min(0).precision(2),
  broker_id: Joi.string().optional().uuid().allow(null),
  broker_commission: Joi.number().optional().min(0).precision(2).allow(null),
  broker_commission_type: Joi.string().optional().valid('rupees', 'percentage', 'weight').default('percentage'),
  quantity: Joi.number().optional().min(0).precision(2).allow(null),
  no_of_bags: Joi.number().optional().integer().min(1).allow(null),
  bag_weight: Joi.number().optional().min(0).precision(2).allow(null),
  cash_discount: Joi.number().optional().min(0).precision(2).allow(null),
  cash_discount_type: Joi.string().optional().valid('rupees', 'percentage').default('rupees'),
  estimated_delivery_time: Joi.number().optional().integer().min(0).allow(null),
  purchaser_id: Joi.string().required().uuid(),
  cooked_rice_image_url: Joi.string().optional().allow(null, '').uri(),
  uncooked_rice_image_url: Joi.string().optional().allow(null, '').uri(),
  status: Joi.string().optional().valid('draft', 'active', 'completed', 'cancelled'),
  notes: Joi.string().optional().allow(null, '').max(1000),
  is_dana_required: Joi.boolean().optional().default(true),
  sauda_date: Joi.string().optional().allow(null, '').isoDate(),
  parameters: saudaParametersSchema,
  created_by: Joi.string().optional().uuid(),
});

export const updateSaudaSchema = Joi.object({
  sauda_type: Joi.string().optional().valid('exgodown', 'for'),
  rice_category: Joi.string()
    .optional()
    .valid(...RICE_CATEGORY_VALUES),
  rice_type: Joi.string()
    .optional()
    .valid(...BASMATI_VARIANT_VALUES, ...NON_BASMATI_VARIANT_VALUES),
  rice_length_id: Joi.string().optional().uuid().allow(null),
  rice_code_id: Joi.string().optional().uuid().allow(null),
  rate: Joi.number().optional().min(0).precision(2),
  broker_id: Joi.string().optional().uuid().allow(null),
  broker_commission: Joi.number().optional().min(0).precision(2).allow(null),
  broker_commission_type: Joi.string().optional().valid('rupees', 'percentage', 'weight'),
  quantity: Joi.number().optional().min(0).precision(2).allow(null),
  no_of_bags: Joi.number().optional().integer().min(1).allow(null),
  bag_weight: Joi.number().optional().min(0).precision(2).allow(null),
  cash_discount: Joi.number().optional().min(0).precision(2).allow(null),
  cash_discount_type: Joi.string().optional().valid('rupees', 'percentage'),
  estimated_delivery_time: Joi.number().optional().integer().min(0).allow(null),
  purchaser_id: Joi.string().optional().uuid(),
  cooked_rice_image_url: Joi.string().optional().allow(null, '').uri(),
  uncooked_rice_image_url: Joi.string().optional().allow(null, '').uri(),
  status: Joi.string().optional().valid('draft', 'active', 'completed', 'cancelled'),
  notes: Joi.string().optional().allow(null, '').max(1000),
  is_dana_required: Joi.boolean().optional(),
  sauda_date: Joi.string().optional().allow(null, '').isoDate(),
  parameters: saudaParametersSchema,
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Sales Sauda validation schemas
const salesSaudaLineItemSchema = Joi.object({
  line_type: Joi.string().optional().valid('product', 'lot').default('product'),
  product_id: Joi.string().optional().uuid().allow(null),
  /** Optional invoice display name for product lines; empty/null → product master name */
  product_alias: Joi.string().optional().trim().max(255).allow(null, ''),
  lot_id: Joi.string().optional().uuid().allow(null),
  packaging_id: Joi.string().optional().uuid().allow(null),
  packet_count: Joi.number().optional().integer().min(1),
  /** Lot lines: optional bag count (not required to match quantity) */
  no_of_bags: Joi.number().optional().integer().min(1).allow(null),
  /** Lot lines: optional kg/bag (defaults from lot master in service if omitted with bags) */
  bag_weight: Joi.number().optional().min(0.001).precision(2).allow(null),
  quantity: Joi.number().optional().min(0.001).precision(3),
  quantity_unit: Joi.string().optional().valid('kg', 'packets').default('kg'),
  rate: Joi.number().required().min(0).precision(2),
  discount_value: Joi.number().optional().min(0).precision(2).default(0),
  discount_type: Joi.string().optional().valid('per_kg', 'percentage').default('per_kg'),
  gst_percent: Joi.number().optional().min(0).precision(2).default(0),
  amount: Joi.any().forbidden(),
  discount_amount: Joi.any().forbidden(),
  gst_amount: Joi.any().forbidden(),
  final_amount: Joi.any().forbidden(),
  sort_order: Joi.number().optional().integer().min(0),
})
  .custom((value, helpers) => {
    const lineType = value.line_type ?? 'product';
    if (lineType === 'lot') {
      if (!value.lot_id) {
        return helpers.error('any.custom', { message: 'lot_id is required when line_type is lot' });
      }
      if (value.product_id) {
        return helpers.error('any.custom', {
          message: 'product_id is not allowed when line_type is lot',
        });
      }
      if (value.product_alias != null && String(value.product_alias).trim() !== '') {
        return helpers.error('any.custom', {
          message: 'product_alias is not allowed when line_type is lot',
        });
      }
      if (value.packaging_id || value.packet_count != null) {
        return helpers.error('any.custom', {
          message: 'packaging_id and packet_count are not allowed on lot lines',
        });
      }
      // quantity OR no_of_bags (service may derive qty from bags × bag_weight). No hard match.
      if (value.quantity == null && value.no_of_bags == null) {
        return helpers.error('any.custom', {
          message: 'quantity or no_of_bags is required when line_type is lot',
        });
      }
    } else {
      if (value.no_of_bags != null || value.bag_weight != null) {
        return helpers.error('any.custom', {
          message: 'no_of_bags and bag_weight are only allowed on lot lines',
        });
      }
      if (!value.product_id) {
        return helpers.error('any.custom', {
          message: 'product_id is required when line_type is product',
        });
      }
      if (value.quantity == null && value.packet_count == null) {
        return helpers.error('any.custom', {
          message: 'quantity or packet_count is required when line_type is product',
        });
      }
    }
    return value;
  })
  .messages({ 'any.custom': '{{#message}}' });

export const createSalesSaudaSchema = Joi.object({
  /** Optional for godown_transfer — server resolves from to_godown_id */
  sales_party_id: Joi.string().optional().uuid(),
  salesman_id: Joi.string().optional().uuid().allow(null),
  salesman_commission_type: Joi.string()
    .optional()
    .allow(null)
    .valid(...SALESMAN_COMMISSION_TYPES),
  salesman_commission_config: Joi.object().optional().allow(null),
  broker_id: Joi.string().optional().uuid().allow(null),
  broker_commission: Joi.number().optional().min(0).precision(2).allow(null),
  broker_commission_type: Joi.string()
    .optional()
    .allow(null)
    .valid('rupees', 'percentage', 'weight'),
  sauda_type: Joi.string()
    .required()
    .valid(...SALES_SAUDA_TYPES),
  movement_type: Joi.string().optional().valid('sale', 'godown_transfer').default('sale'),
  from_godown_id: Joi.string().optional().uuid().allow(null),
  to_godown_id: Joi.string().optional().uuid().allow(null),
  status: Joi.string().optional().valid('draft', 'order', 'cancelled').default('draft'),
  sauda_date: Joi.string().optional().allow(null, '').isoDate(),
  billing_address: addressSchema.optional().allow(null),
  delivery_address: addressSchema.optional().allow(null),
  notes: Joi.string().optional().allow(null, '').max(2000),
  payment_terms: Joi.string().optional().trim().max(100).allow(null, ''),
  customer_po_url: Joi.string().optional().allow(null, '').uri(),
  email_attachment_url: Joi.string().optional().allow(null, '').uri(),
  agreement_url: Joi.string().optional().allow(null, '').uri(),
  whatsapp_screenshot_url: Joi.string().optional().allow(null, '').uri(),
  amount: Joi.any().forbidden(),
  total_amount: Joi.any().forbidden(),
  lines: Joi.array().items(salesSaudaLineItemSchema).optional().min(0),
  created_by: Joi.string().optional().uuid(),
})
  .and('salesman_commission_type', 'salesman_commission_config')
  .and('broker_commission', 'broker_commission_type')
  .custom((value, helpers) => {
    const movement = value.movement_type ?? 'sale';
    if (movement === 'sale') {
      if (!value.sales_party_id) {
        return helpers.error('any.custom', { message: 'sales_party_id is required for sale' });
      }
      if (value.from_godown_id || value.to_godown_id) {
        return helpers.error('any.custom', {
          message: 'from_godown_id and to_godown_id are only allowed for godown_transfer',
        });
      }
      if (
        (value.broker_commission != null || value.broker_commission_type != null) &&
        !value.broker_id
      ) {
        return helpers.error('any.custom', {
          message: 'broker_id is required when broker commission is set',
        });
      }
    } else if (movement === 'godown_transfer') {
      if (!value.from_godown_id || !value.to_godown_id) {
        return helpers.error('any.custom', {
          message: 'from_godown_id and to_godown_id are required for godown_transfer',
        });
      }
      if (value.from_godown_id === value.to_godown_id) {
        return helpers.error('any.custom', {
          message: 'from_godown_id and to_godown_id must be different',
        });
      }
      if (value.salesman_commission_type != null || value.salesman_commission_config != null) {
        return helpers.error('any.custom', {
          message: 'Commission is not allowed for godown_transfer',
        });
      }
      if (
        value.broker_id != null ||
        value.broker_commission != null ||
        value.broker_commission_type != null
      ) {
        return helpers.error('any.custom', {
          message: 'Broker commission is not allowed for godown_transfer',
        });
      }
    }
    return value;
  })
  .messages({ 'any.custom': '{{#message}}' });

export const updateSalesSaudaSchema = Joi.object({
  sales_party_id: Joi.string().optional().uuid(),
  salesman_id: Joi.string().optional().uuid().allow(null),
  salesman_commission_type: Joi.string()
    .optional()
    .allow(null)
    .valid(...SALESMAN_COMMISSION_TYPES),
  salesman_commission_config: Joi.object().optional().allow(null),
  broker_id: Joi.string().optional().uuid().allow(null),
  broker_commission: Joi.number().optional().min(0).precision(2).allow(null),
  broker_commission_type: Joi.string()
    .optional()
    .allow(null)
    .valid('rupees', 'percentage', 'weight'),
  sauda_type: Joi.string()
    .optional()
    .valid(...SALES_SAUDA_TYPES),
  movement_type: Joi.string().optional().valid('sale', 'godown_transfer'),
  from_godown_id: Joi.string().optional().uuid().allow(null),
  to_godown_id: Joi.string().optional().uuid().allow(null),
  status: Joi.string().optional().valid('draft', 'order', 'cancelled'),
  sauda_date: Joi.string().optional().allow(null, '').isoDate(),
  billing_address: addressSchema.optional().allow(null),
  delivery_address: addressSchema.optional().allow(null),
  notes: Joi.string().optional().allow(null, '').max(2000),
  payment_terms: Joi.string().optional().trim().max(100).allow(null, ''),
  customer_po_url: Joi.string().optional().allow(null, '').uri(),
  email_attachment_url: Joi.string().optional().allow(null, '').uri(),
  agreement_url: Joi.string().optional().allow(null, '').uri(),
  whatsapp_screenshot_url: Joi.string().optional().allow(null, '').uri(),
  amount: Joi.any().forbidden(),
  total_amount: Joi.any().forbidden(),
  lines: Joi.array().items(salesSaudaLineItemSchema).optional(),
  updated_by: Joi.string().optional().uuid(),
})
  .and('salesman_commission_type', 'salesman_commission_config')
  .and('broker_commission', 'broker_commission_type')
  .min(1);

/** PATCH /sales-saudas/:id/salesman — the only edit allowed after finalize / invoicing. */
export const updateSalesSaudaSalesmanSchema = Joi.object({
  salesman_id: Joi.string().uuid().allow(null).required(),
  salesman_commission_type: Joi.string()
    .optional()
    .allow(null)
    .valid(...SALESMAN_COMMISSION_TYPES),
  salesman_commission_config: Joi.object().optional().allow(null),
}).and('salesman_commission_type', 'salesman_commission_config');

export const otherTransportChargeItemSchema = Joi.object({
  name: Joi.string().trim().min(1).max(255).required(),
  amount: Joi.number().min(0).precision(2).required(),
});

// Invoice Dispatch validation schemas
export const createInvoiceDispatchSchema = Joi.object({
  /** Legacy single-sauda create. Prefer sales_sauda_ids for multi-sauda clubbing. */
  sales_sauda_id: Joi.string().optional().uuid(),
  /**
   * One or more finalized sale saudas to attach.
   * Multi-sauda requires same sales_party_id + same delivery_address; sale movement only.
   */
  sales_sauda_ids: Joi.array().items(Joi.string().uuid()).min(1).optional(),
  /** Fulfillment / from godown (for godown_transfer must match sauda.from_godown_id) */
  godown_id: Joi.string().required().uuid(),
  /**
   * Optional for godown_transfer; if sent must match sauda.to_godown_id.
   * Server always sets destination from the sauda when movement_type is godown_transfer.
   */
  to_godown_id: Joi.string().optional().uuid().allow(null),
  /** Auto-generated from godown GST state + FY; clients must not send */
  internal_invoice_number: Joi.forbidden(),
  dispatch_date: Joi.string().optional().allow(null, '').isoDate(),
  transporter_id: Joi.string().optional().uuid().allow(null),
  vehicle_id: Joi.string().optional().uuid().allow(null),
  driver_id: Joi.string().optional().uuid().allow(null),
  /** Lorry Receipt / transporter document number */
  lr_number: Joi.string().optional().allow(null, '').trim().max(100),
  transportation_cost: Joi.number().optional().min(0).precision(2).allow(null),
  loading_charge: Joi.number().optional().min(0).precision(2).allow(null),
  unloading_charge: Joi.number().optional().min(0).precision(2).allow(null),
  bilty_charge: Joi.number().optional().min(0).precision(2).allow(null),
  other_transport_charges: Joi.array().items(otherTransportChargeItemSchema).max(20).optional(),
  distance_km: Joi.number().optional().min(0).allow(null),
  route_description: Joi.string().optional().allow(null, '').max(1000),
  usp: Joi.string().optional().allow(null, '').max(2000),
  /**
   * Optional partial dispatch lines. Omit to dispatch full remaining qty per sauda line.
   * Product/rate/packaging come from the sauda line.
   * Send quantity (kg) and/or packet_count (bags); packet_count derives qty via packaging capacity.
   * Lines may span any of the linked saudas (keyed by sales_sauda_line_id).
   */
  lines: Joi.array()
    .items(
      Joi.object({
        sales_sauda_line_id: Joi.string().required().uuid(),
        quantity: Joi.number().positive().optional(),
        packet_count: Joi.number().integer().positive().optional(),
        /** Lot lines: optional override; not required to match quantity */
        no_of_bags: Joi.number().integer().min(1).optional().allow(null),
        bag_weight: Joi.number().min(0.001).precision(2).optional().allow(null),
      }).or('quantity', 'packet_count', 'no_of_bags')
    )
    .min(1)
    .optional(),
})
  .or('sales_sauda_id', 'sales_sauda_ids')
  .custom((value, helpers) => {
    if (value.sales_sauda_id && value.sales_sauda_ids?.length) {
      if (!value.sales_sauda_ids.includes(value.sales_sauda_id)) {
        return helpers.error('any.custom', {
          message: 'sales_sauda_id must be included in sales_sauda_ids when both are sent',
        });
      }
    }
    return value;
  }, 'sales_sauda_id within sales_sauda_ids')
  .messages({ 'any.custom': '{{#message}}' });

/** Body for PUT /invoice-dispatches/:id — any status; sauda/godown/invoice number/status/lines locked */
export const updateInvoiceDispatchSchema = Joi.object({
  sales_sauda_id: Joi.forbidden(),
  sales_sauda_ids: Joi.forbidden(),
  godown_id: Joi.forbidden(),
  internal_invoice_number: Joi.forbidden(),
  status: Joi.forbidden(),
  dispatch_date: Joi.string().optional().allow(null, '').isoDate(),
  transporter_id: Joi.string().optional().uuid().allow(null),
  vehicle_id: Joi.string().optional().uuid().allow(null),
  driver_id: Joi.string().optional().uuid().allow(null),
  lr_number: Joi.string().optional().allow(null, '').trim().max(100),
  transportation_cost: Joi.number().optional().min(0).precision(2).allow(null),
  loading_charge: Joi.number().optional().min(0).precision(2).allow(null),
  unloading_charge: Joi.number().optional().min(0).precision(2).allow(null),
  bilty_charge: Joi.number().optional().min(0).precision(2).allow(null),
  other_transport_charges: Joi.array().items(otherTransportChargeItemSchema).max(20).optional(),
  distance_km: Joi.number().optional().min(0).allow(null),
  route_description: Joi.string().optional().allow(null, '').max(1000),
  usp: Joi.string().optional().allow(null, '').max(2000),
}).min(1);

/** Body for POST /invoice-dispatches/:id/e-way-bill */
export const generateEWayBillSchema = Joi.object({
  vehicle_number: Joi.string().optional().allow(null, '').trim().max(50),
  distance_km: Joi.number().optional().min(0).allow(null),
  route: Joi.string().optional().allow(null, '').max(1000),
  transporter_id: Joi.string().optional().uuid().allow(null),
  lr_number: Joi.string().optional().allow(null, '').trim().max(100),
});

/** Body for POST /invoice-dispatches/:id/e-way-bill/cancel */
export const cancelEWayBillSchema = Joi.object({
  reason_of_cancel: Joi.string()
    .valid(...E_WAY_BILL_CANCEL_REASONS)
    .required(),
  cancel_remark: Joi.string().required().trim().min(2).max(500),
});

/** Body for POST /invoice-dispatches/e-way-bills/lookup */
export const lookupEWayBillsSchema = Joi.object({
  ids: Joi.array().items(Joi.string().uuid()).min(1).max(200).required(),
});

/** Body for POST /invoice-dispatches/:id/cancel */
export const cancelInvoiceDispatchSchema = Joi.object({
  reason: Joi.string().required().trim().min(1).max(2000),
});

// Credit Note validation schemas
const creditNoteLineSchema = Joi.object({
  invoice_dispatch_line_id: Joi.string().required().uuid(),
  product_id: Joi.string().optional().uuid().allow(null),
  product_alias: Joi.string().optional().trim().max(255).allow(null, ''),
  brand: Joi.string().optional().trim().max(255).allow(null, ''),
  hsn_code: Joi.string().optional().trim().max(20).allow(null, ''),
  quantity_returned: Joi.number().optional().min(0).precision(3),
  quantity_credited: Joi.number().optional().min(0).precision(3),
  quantity_actual_returned: Joi.number().optional().min(0).precision(3).allow(null),
  quantity_verified: Joi.number().optional().min(0).precision(3).allow(null),
  corrected_rate: Joi.number().optional().min(0).precision(4).allow(null),
  credit_taxable_input: Joi.number().optional().min(0).precision(2).allow(null),
});

const creditNoteTypeSchema = Joi.string().valid(
  'rate_difference',
  'commercial_discount',
  'other',
  'sales_return_full',
  'sales_return_partial',
  'short_quantity',
  'quality_issue',
  'damaged_goods'
);

const creditNoteCouponStatusSchema = Joi.string().valid(
  'returned_with_goods',
  'already_given',
  'already_redeemed',
  'not_applicable'
);

const creditNoteMaterialConditionSchema = Joi.string().valid(
  'saleable',
  'broken_bag',
  'damaged_reprocess',
  'scrap',
  'destroy'
);

export const createCreditNoteSchema = Joi.object({
  invoice_dispatch_id: Joi.string().required().uuid(),
  credit_note_type: creditNoteTypeSchema.required(),
  credit_note_date: Joi.string().optional().allow(null, '').isoDate(),
  reason: Joi.string().required().trim().min(1).max(2000),
  coupon_status: creditNoteCouponStatusSchema.optional(),
  material_condition: creditNoteMaterialConditionSchema.optional().allow(null),
  receiving_godown_id: Joi.string().optional().uuid().allow(null),
  lines: Joi.array().items(creditNoteLineSchema).optional(),
});

export const updateCreditNoteSchema = Joi.object({
  credit_note_type: creditNoteTypeSchema.optional(),
  credit_note_date: Joi.string().optional().allow(null, '').isoDate(),
  reason: Joi.string().optional().trim().min(1).max(2000),
  coupon_status: creditNoteCouponStatusSchema.optional(),
  material_condition: creditNoteMaterialConditionSchema.optional().allow(null),
  receiving_godown_id: Joi.string().optional().uuid().allow(null),
  edit_reason: Joi.string().required().trim().min(1).max(2000),
  lines: Joi.array().items(creditNoteLineSchema).optional(),
});

export const cancelCreditNoteSchema = Joi.object({
  reason: Joi.string().required().trim().min(1).max(2000),
});

const debitNoteTypeSchema = Joi.string().valid('coupon', 'other');

export const debitNoteCouponLineSchema = Joi.object({
  coupon_id: Joi.string().uuid().optional(),
  redemption_id: Joi.string().uuid().optional(),
  serial_number: Joi.string().trim().required().max(64),
  code: Joi.string().trim().required().max(32),
  taxable_amount: Joi.number().positive().required(),
});

export const debitNoteGoodsLineSchema = Joi.object({
  invoice_dispatch_line_id: Joi.string().uuid().required(),
  product_alias: Joi.string().trim().max(255).optional().allow(null, ''),
  brand: Joi.string().trim().max(255).optional().allow(null, ''),
  hsn_code: Joi.string().trim().max(32).optional().allow(null, ''),
  quantity: Joi.number().positive().optional(),
  debit_taxable_input: Joi.number().positive().required(),
});

export const createDebitNoteSchema = Joi.object({
  invoice_dispatch_id: Joi.string().uuid().required(),
  debit_note_type: debitNoteTypeSchema.required(),
  debit_note_date: Joi.string().optional().allow(null, '').isoDate(),
  reason: Joi.string().required().trim().min(1).max(2000),
  coupon_lines: Joi.when('debit_note_type', {
    is: 'coupon',
    then: Joi.array().items(debitNoteCouponLineSchema).min(1).required(),
    otherwise: Joi.forbidden(),
  }),
  goods_lines: Joi.when('debit_note_type', {
    is: 'other',
    then: Joi.array().items(debitNoteGoodsLineSchema).min(1).required(),
    otherwise: Joi.forbidden(),
  }),
});

export const updateDebitNoteSchema = Joi.object({
  debit_note_type: debitNoteTypeSchema.optional(),
  debit_note_date: Joi.string().optional().allow(null, '').isoDate(),
  reason: Joi.string().optional().trim().min(1).max(2000),
  edit_reason: Joi.string().required().trim().min(1).max(2000),
  coupon_lines: Joi.array().items(debitNoteCouponLineSchema).optional(),
  goods_lines: Joi.array().items(debitNoteGoodsLineSchema).optional(),
});

export const cancelDebitNoteSchema = Joi.object({
  reason: Joi.string().required().trim().min(1).max(2000),
});

export const creditNoteAttachmentTypeSchema = Joi.string().valid(
  'customer_letter',
  'lr_copy',
  'return_receipt',
  'weighbridge_slip',
  'goods_photo',
  'credit_note_pdf',
  'other'
);

// Inward Slip Pass validation schemas
export const createLotSchema = Joi.object({
  sauda_id: Joi.string().required().uuid(),
  godown_id: Joi.string().required().uuid(),
  lot_number: Joi.string().required().max(255),
  rice_category: Joi.forbidden(),
  rice_code_id: Joi.forbidden(),
  rice_type: Joi.forbidden(),
  rice_length_id: Joi.forbidden(),
  no_of_bags: Joi.number().required().integer().min(1),
  bag_weight: Joi.number().optional().min(0).precision(2),
  bill_weight: Joi.number().required().min(0).precision(2),
  received_weight: Joi.number().required().min(0).precision(2),
  rate: Joi.number().required().min(0).precision(2),
  /** Set only by server (kaanta flow); clients must not send */
  inward_slip_pass_created_at: Joi.forbidden(),
  created_by: Joi.string().optional().uuid(),
});

export const updateLotSchema = Joi.object({
  godown_id: Joi.forbidden(),
  lot_number: Joi.string().optional().max(255),
  rice_category: Joi.forbidden(),
  rice_code_id: Joi.forbidden(),
  rice_type: Joi.forbidden(),
  rice_length_id: Joi.forbidden(),
  no_of_bags: Joi.number().optional().integer().min(1),
  bag_weight: Joi.number().optional().min(0).precision(2).allow(null),
  bill_weight: Joi.number().optional().min(0).precision(2),
  received_weight: Joi.number().optional().min(0).precision(2),
  rate: Joi.number().optional().min(0).precision(2),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const lotImportApplySchema = Joi.object({
  preview_token: Joi.string().required().uuid(),
  extra_lots_policy: Joi.string().valid('keep_renumber_after', 'unchanged').optional(),
  skip_blocked_deletes: Joi.boolean().optional(),
});

// Kaanta validation schemas
export const createKaantaSchema = Joi.object({
  godown_id: Joi.string().optional().uuid(),
  sauda_id: Joi.string().required().uuid(),
  inward_slip_pass_id: Joi.string().required().uuid(),
  full_truck_weight: Joi.number().required().min(0).precision(2),
  empty_truck_weight: Joi.number().required().min(0).precision(2),
  said_sent_weight: Joi.number().optional().min(0).precision(2).allow(null),
  bag_weight: Joi.number().required().min(0).precision(2),
  no_of_bags: Joi.number().required().integer().min(1),
  bag_type: Joi.string().required().valid(...BAG_TYPE_VALUES),
  ticket_number: Joi.string().optional().allow(null, '').trim().max(50),
  parchi_vehicle_number: Joi.string().optional().allow(null, '').trim().max(50),
  created_by: Joi.string().optional().uuid(),
});

export const updateKaantaSchema = Joi.object({
  full_truck_weight: Joi.number().optional().min(0).precision(2),
  empty_truck_weight: Joi.number().optional().min(0).precision(2),
  said_sent_weight: Joi.number().optional().min(0).precision(2).allow(null),
  bag_weight: Joi.number().optional().min(0).precision(2),
  no_of_bags: Joi.number().optional().integer().min(1),
  bag_type: Joi.string().optional().valid(...BAG_TYPE_VALUES),
  ticket_number: Joi.string().optional().allow(null, '').trim().max(50),
  parchi_vehicle_number: Joi.string().optional().allow(null, '').trim().max(50),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const extractKaantaWeightsSchema = Joi.object({
  inward_slip_pass_id: Joi.string().optional().uuid(),
});

export const extractPurchaseBillSchema = Joi.object({
  inward_slip_pass_id: Joi.string().optional().uuid(),
  party_name: Joi.string().optional().allow(null, '').trim().max(255),
  vehicle_id: Joi.string().optional().uuid(),
  transporter_id: Joi.string().optional().uuid(),
  sauda_ids: Joi.array().items(Joi.string().uuid()).optional().default([]),
});

export const extractBiltiSchema = Joi.object({
  inward_slip_pass_id: Joi.string().optional().uuid(),
  party_name: Joi.string().optional().allow(null, '').trim().max(255),
  vehicle_id: Joi.string().optional().uuid(),
});

// Vehicle validation schemas
export const createVehicleSchema = Joi.object({
  vehicle_number: Joi.string().required().uppercase().trim().max(50),
  rc_number: Joi.string().optional().allow(null, '').uppercase().trim().max(50),
  owner_name: Joi.string().optional().allow(null, '').trim().max(255),
  vehicle_class: Joi.string().optional().allow(null, '').max(50),
  fuel_type: Joi.string().optional().allow(null, '').max(50),
  maker_model: Joi.string().optional().allow(null, '').max(255),
  registration_date: Joi.date().optional().allow(null).iso(),
  insurance_validity: Joi.date().optional().allow(null).iso(),
  fitness_validity: Joi.date().optional().allow(null).iso(),
  permit_validity: Joi.date().optional().allow(null).iso(),
  challan_details: Joi.array().optional().allow(null),
  transporter_ids: Joi.array().items(Joi.string().uuid()).optional().allow(null),
  is_verified: Joi.boolean().optional().allow(null),
  verified_at: Joi.date().optional().allow(null).iso(),
  verification_details: vehicleVerificationDetailsSchema,
  is_active: Joi.boolean().optional(),
  created_by: Joi.string().optional().uuid(),
});

export const updateVehicleSchema = Joi.object({
  vehicle_number: Joi.string().optional().uppercase().trim().max(50),
  rc_number: Joi.string().optional().allow(null, '').uppercase().trim().max(50),
  owner_name: Joi.string().optional().allow(null, '').trim().max(255),
  vehicle_class: Joi.string().optional().allow(null, '').max(50),
  fuel_type: Joi.string().optional().allow(null, '').max(50),
  maker_model: Joi.string().optional().allow(null, '').max(255),
  registration_date: Joi.date().optional().allow(null).iso(),
  insurance_validity: Joi.date().optional().allow(null).iso(),
  fitness_validity: Joi.date().optional().allow(null).iso(),
  permit_validity: Joi.date().optional().allow(null).iso(),
  challan_details: Joi.array().optional().allow(null),
  transporter_ids: Joi.array().items(Joi.string().uuid()).optional().allow(null),
  is_verified: Joi.boolean().optional().allow(null),
  verified_at: Joi.date().optional().allow(null).iso(),
  verification_details: vehicleVerificationDetailsSchema,
  is_active: Joi.boolean().optional(),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const verifyVehicleSchema = Joi.object({
  vehicle_number: Joi.string().required().uppercase().trim(),
  vehicle_id: Joi.string().uuid().optional(),
});

export const createInwardSlipPassSchema = Joi.object({
  sauda_ids: Joi.array().items(Joi.string().uuid()).optional().min(1),
  godown_id: Joi.string().required().uuid(),
  slip_number: Joi.string().optional().allow(null, '').max(255),
  date: Joi.string().required().isoDate(),
  vehicle_id: Joi.string().required().uuid(),
  party_name: Joi.string().required().max(255),
  party_address: Joi.string().optional().allow(null, ''),
  party_gst_number: Joi.string().optional().allow(null, '').length(15),
  party_pan_number: Joi.string().optional().allow(null, '').length(10),
  transporter_id: Joi.string().optional().uuid().allow(null),
  transportation_cost: Joi.number().optional().min(0).precision(2),
  status: Joi.string().optional().valid('pending', 'completed'),
  other_bills: Joi.array().items(
    Joi.object({
      name: Joi.string().required(),
      url: Joi.string().required().uri(),
      uploaded_at: Joi.string().required().isoDate(),
    })
  ).optional(),
  bill_pdf_url: Joi.string().optional().allow(null, '').uri(),
  bilti_image_url: Joi.string().optional().allow(null, '').uri(),
  bilti_pdf_url: Joi.string().optional().allow(null, '').uri(),
  eway_bill_number: Joi.string().optional().allow(null, '').max(255),
  eway_bill_url: Joi.string().optional().allow(null, '').uri(),
  notes: Joi.string().optional().allow(null, '').max(1000),
  created_by: Joi.string().optional().uuid(),
});

export const updateInwardSlipPassSchema = Joi.object({
  sauda_ids: Joi.array().items(Joi.string().uuid()).optional().min(0),
  godown_id: Joi.string().optional().uuid(),
  slip_number: Joi.string().optional().max(255),
  date: Joi.string().optional().isoDate(),
  vehicle_id: Joi.string().optional().uuid(),
  party_name: Joi.string().optional().max(255),
  party_address: Joi.string().optional().allow(null, ''),
  party_gst_number: Joi.string().optional().allow(null, '').length(15),
  party_pan_number: Joi.string().optional().allow(null, '').length(10),
  transporter_id: Joi.string().optional().uuid().allow(null),
  transportation_cost: Joi.number().optional().min(0).precision(2),
  status: Joi.string().optional().valid('pending', 'completed'),
  other_bills: Joi.array().items(
    Joi.object({
      name: Joi.string().required(),
      url: Joi.string().required().uri(),
      uploaded_at: Joi.string().required().isoDate(),
    })
  ).optional(),
  bill_pdf_url: Joi.string().optional().allow(null, '').uri(),
  bilti_image_url: Joi.string().optional().allow(null, '').uri(),
  bilti_pdf_url: Joi.string().optional().allow(null, '').uri(),
  eway_bill_number: Joi.string().optional().allow(null, '').max(255),
  eway_bill_url: Joi.string().optional().allow(null, '').uri(),
  notes: Joi.string().optional().allow(null, '').max(1000),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Purchase validation schemas
export const createPurchaseSchema = Joi.object({
  vendor_id: Joi.string().required().uuid(),
  sauda_ids: Joi.array().items(Joi.string().uuid()).optional(),
  inward_slip_pass_ids: Joi.array().items(Joi.string().uuid()).optional(),
  lot_ids: Joi.array().items(Joi.string().uuid()).optional(),
  broker_id: Joi.string().optional().uuid().allow(null),
  broker_commission: Joi.number().optional().min(0).precision(2),
  broker_commission_type: Joi.string().optional().valid('rupees', 'percentage', 'weight').default('percentage'),
  cash_discount: Joi.number().optional().min(0).precision(2),
  cash_discount_type: Joi.string().optional().valid('rupees', 'percentage').default('rupees'),
  transportation_cost: Joi.number().optional().min(0).precision(2),
  invoice_number: Joi.string().optional().allow(null, '').max(255),
  invoice_date: Joi.string().optional().allow(null, '').isoDate(),
  rate: Joi.number().optional().min(0).precision(2),
  total_weight: Joi.number().optional().min(0).precision(2),
  total_amount: Joi.number().optional().min(0).precision(2),
  igst_amount: Joi.number().optional().min(0).precision(2),
  igst_percentage: Joi.number().optional().min(0).max(100).precision(2),
  freight_status: Joi.string().optional().allow(null, '').max(50),
  truck_number: Joi.string().optional().allow(null, '').max(50),
  transport_name: Joi.string().optional().allow(null, '').max(255),
  goods_dispatched_from: Joi.string().optional().allow(null, '').max(255),
  goods_dispatched_to: Joi.string().optional().allow(null, '').max(255),
  purchase_date: Joi.string().required().isoDate(),
  expected_quantity: Joi.number().optional().min(0).precision(2),
  notes: Joi.string().optional().allow(null, '').max(1000),
  created_by: Joi.string().optional().uuid(),
});

export const updatePurchaseSchema = Joi.object({
  broker_id: Joi.string().optional().uuid().allow(null),
  broker_commission: Joi.number().optional().min(0).precision(2),
  broker_commission_type: Joi.string().optional().valid('rupees', 'percentage', 'weight'),
  payment_advice_id: Joi.string().optional().uuid().allow(null),
  cash_discount: Joi.number().optional().min(0).precision(2),
  cash_discount_type: Joi.string().optional().valid('rupees', 'percentage'),
  transportation_cost: Joi.number().optional().min(0).precision(2),
  invoice_number: Joi.string().optional().allow(null, '').max(255),
  invoice_date: Joi.string().optional().allow(null, '').isoDate(),
  rate: Joi.number().optional().min(0).precision(2),
  total_weight: Joi.number().optional().min(0).precision(2),
  total_amount: Joi.number().optional().min(0).precision(2),
  igst_amount: Joi.number().optional().min(0).precision(2),
  igst_percentage: Joi.number().optional().min(0).max(100).precision(2),
  freight_status: Joi.string().optional().allow(null, '').max(50),
  truck_number: Joi.string().optional().allow(null, '').max(50),
  transport_name: Joi.string().optional().allow(null, '').max(255),
  goods_dispatched_from: Joi.string().optional().allow(null, '').max(255),
  goods_dispatched_to: Joi.string().optional().allow(null, '').max(255),
  purchase_date: Joi.string().optional().isoDate(),
  expected_quantity: Joi.number().optional().min(0).precision(2),
  notes: Joi.string().optional().allow(null, '').max(1000),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Payment Advice validation schemas
const paymentAdviceChargeSchema = Joi.object({
  charge_name: Joi.string().required().max(255),
  charge_value: Joi.number().required().min(0).precision(2),
  charge_type: Joi.string().optional().valid('percentage', 'fixed'),
});

export const createPaymentAdviceSchema = Joi.object({
  sauda_id: Joi.string().optional().uuid().allow(null, ''),
  inward_slip_pass_id: Joi.string().optional().uuid().allow(null, ''),
  payer_id: Joi.string().optional().uuid().allow(null, ''),
  recipient_id: Joi.string().optional().uuid().allow(null, ''),
  sr_number: Joi.string().optional().allow(null, '').max(50),
  party_name: Joi.string().optional().allow(null, '').max(255),
  party_address: Joi.string().optional().allow(null, ''),
  broker_name: Joi.string().optional().allow(null, '').max(255),
  invoice_number: Joi.string().optional().allow(null, '').max(255),
  invoice_date: Joi.string().optional().allow(null, '').isoDate(),
  bill_number: Joi.string().optional().allow(null, '').max(255),
  truck_number: Joi.string().optional().allow(null, '').max(50),
  item: Joi.string().optional().allow(null, '').max(100),
  total_bags: Joi.number().optional().integer().min(0),
  due_date: Joi.string().optional().allow(null, '').isoDate(),
  bill_weight: Joi.number().optional().min(0).precision(2),
  kanta_weight: Joi.number().optional().min(0).precision(2),
  dana_deduction: Joi.number().optional().min(0).precision(2),
  final_weight: Joi.number().optional().min(0).precision(2),
  rate: Joi.number().optional().min(0).precision(2),
  amount: Joi.number().optional().min(0).precision(2), // Optional - auto-calculated from sauda/ISP summary
  transaction_id: Joi.string().optional().allow(null, '').max(255),
  date_of_payment: Joi.string().required().isoDate(),
  status: Joi.string().optional().valid('pending', 'completed', 'failed'),
  payment_slip_image_url: Joi.string().optional().allow(null, '').uri(),
  notes: Joi.string().optional().allow(null, '').max(1000),
  charges: Joi.array().items(paymentAdviceChargeSchema).optional(),
  created_by: Joi.string().optional().uuid(),
}).custom((value, helpers) => {
  // Convert empty strings to null
  if (value.payer_id === '') value.payer_id = null;
  if (value.recipient_id === '') value.recipient_id = null;
  if (value.sauda_id === '') value.sauda_id = null;
  if (value.inward_slip_pass_id === '') value.inward_slip_pass_id = null;
  
  // At least one of sauda_id or inward_slip_pass_id must be provided
  if (!value.sauda_id && !value.inward_slip_pass_id) {
    return helpers.error('any.custom', { message: 'Either sauda_id or inward_slip_pass_id must be provided' });
  }
  return value;
});

export const paymentAdvicePreviewQuerySchema = Joi.object({
  sauda_id: Joi.string().optional().uuid(),
  inward_slip_pass_id: Joi.string().optional().uuid(),
  godown_id: Joi.string().optional().uuid(),
  total_charges: Joi.number().optional().min(0).precision(2).default(0),
}).custom((value, helpers) => {
  if (!value.sauda_id && !value.inward_slip_pass_id) {
    return helpers.error('any.custom', {
      message: 'Either sauda_id or inward_slip_pass_id must be provided',
    });
  }
  return value;
});

export const updatePaymentAdviceSchema = Joi.object({
  sauda_id: Joi.string().optional().uuid().allow(null, ''),
  inward_slip_pass_id: Joi.string().optional().uuid().allow(null, ''),
  payer_id: Joi.string().optional().uuid().allow(null, ''),
  recipient_id: Joi.string().optional().uuid().allow(null, ''),
  sr_number: Joi.string().optional().allow(null, '').max(50),
  party_name: Joi.string().optional().allow(null, '').max(255),
  party_address: Joi.string().optional().allow(null, ''),
  broker_name: Joi.string().optional().allow(null, '').max(255),
  invoice_number: Joi.string().optional().allow(null, '').max(255),
  invoice_date: Joi.string().optional().allow(null, '').isoDate(),
  bill_number: Joi.string().optional().allow(null, '').max(255),
  truck_number: Joi.string().optional().allow(null, '').max(50),
  item: Joi.string().optional().allow(null, '').max(100),
  total_bags: Joi.number().optional().integer().min(0),
  due_date: Joi.string().optional().allow(null, '').isoDate(),
  bill_weight: Joi.number().optional().min(0).precision(2),
  kanta_weight: Joi.number().optional().min(0).precision(2),
  dana_deduction: Joi.number().optional().min(0).precision(2),
  final_weight: Joi.number().optional().min(0).precision(2),
  rate: Joi.number().optional().min(0).precision(2),
  amount: Joi.number().optional().min(0).precision(2),
  transaction_id: Joi.string().optional().allow(null, '').max(255),
  date_of_payment: Joi.string().optional().isoDate(),
  status: Joi.string().optional().valid('pending', 'completed', 'failed'),
  payment_slip_image_url: Joi.string().optional().allow(null, '').uri(),
  notes: Joi.string().optional().allow(null, '').max(1000),
  updated_by: Joi.string().optional().uuid(),
  charges: Joi.array().items(paymentAdviceChargeSchema).optional(),
}).custom((value) => {
  // Convert empty strings to null
  if (value.payer_id === '') value.payer_id = null;
  if (value.recipient_id === '') value.recipient_id = null;
  if (value.sauda_id === '') value.sauda_id = null;
  if (value.inward_slip_pass_id === '') value.inward_slip_pass_id = null;
  return value;
}).min(1);

export const createPaymentAdviceChargeSchema = Joi.object({
  charge_name: Joi.string().required().max(255),
  charge_value: Joi.number().required().min(0).precision(2),
  charge_type: Joi.string().optional().valid('percentage', 'fixed'),
});

// Recipe validation schemas
const recipeFormulaItemSchema = Joi.object({
  lot_id: Joi.string().required().uuid(),
  percentage: Joi.number().required().min(0).max(100).precision(2),
});

export const createRecipeSchema = Joi.object({
  recipe_name: Joi.string().required().min(1).max(255),
  formula: Joi.array().items(recipeFormulaItemSchema).required().min(1),
  created_by: Joi.string().optional().uuid(),
});

export const updateRecipeSchema = Joi.object({
  recipe_name: Joi.string().optional().min(1).max(255),
  formula: Joi.array().items(recipeFormulaItemSchema).optional().min(1),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const recipeCostPreviewByFormulaSchema = Joi.object({
  quantity_kg: Joi.number().required().min(0.001).precision(3),
  formula: Joi.array().items(recipeFormulaItemSchema).required().min(1),
});

export const recipeCostPreviewByRecipeIdSchema = Joi.object({
  quantity_kg: Joi.number().required().min(0.001).precision(3),
});

// Product validation schemas (clean Product Master + sales-safe dual fields)
export const createProductSchema = Joi.object({
  name: Joi.string().required().min(1).max(255),
  description: Joi.string().optional().allow(null, ''),
  brand_id: Joi.string().required().uuid(),
  rice_category: Joi.string().required().valid('basmati', 'non_basmati'),
  rice_variant: Joi.string()
    .required()
    .when('rice_category', {
      is: 'basmati',
      then: Joi.valid(...BASMATI_VARIANT_VALUES),
      otherwise: Joi.valid(...NON_BASMATI_VARIANT_VALUES),
    }),
  hsn_code: Joi.string()
    .optional()
    .valid(...HSN_CODES)
    .allow(null, ''),
  bag_image_url: Joi.string().required().uri().max(2000),
  status: Joi.string().optional().valid('active', 'inactive', 'discontinued'),
  /** Legacy optional — ignored when brand_id / rice_category present */
  brand: Joi.string().optional().allow(null, ''),
  rice_type: Joi.string().optional().valid('basmati', 'non_basmati', 'parboiled', 'raw', 'raw_basmati', 'steam_basmati', 'white_sella', 'golden_sella').allow(null, ''),
  created_by: Joi.string().optional().uuid(),
});

export const updateProductSchema = Joi.object({
  name: Joi.string().optional().min(1).max(255),
  description: Joi.string().optional().allow(null, ''),
  brand_id: Joi.string().optional().uuid(),
  rice_category: Joi.string().optional().valid('basmati', 'non_basmati'),
  rice_variant: Joi.string()
    .optional()
    .valid(...BASMATI_VARIANT_VALUES, ...NON_BASMATI_VARIANT_VALUES),
  hsn_code: Joi.string()
    .optional()
    .valid(...HSN_CODES)
    .allow(null, ''),
  bag_image_url: Joi.string().optional().uri().max(2000).allow(null, ''),
  status: Joi.string().optional().valid('active', 'inactive', 'discontinued'),
  brand: Joi.string().optional().allow(null, ''),
  rice_type: Joi.string().optional().valid('basmati', 'non_basmati', 'parboiled', 'raw', 'raw_basmati', 'steam_basmati', 'white_sella', 'golden_sella').allow(null, ''),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const productSuggestQuerySchema = Joi.object({
  brand_id: Joi.string().optional().uuid(),
  q: Joi.string().required().min(2).max(255),
});

export const createBrandSchema = Joi.object({
  name: Joi.string().required().min(1).max(100),
  code_prefix: Joi.string().required().min(1).max(20).pattern(/^[A-Za-z0-9]+$/),
  status: Joi.string().optional().valid('active', 'inactive'),
  created_by: Joi.string().optional().uuid(),
});

export const updateBrandSchema = Joi.object({
  name: Joi.string().optional().min(1).max(100),
  code_prefix: Joi.string().optional().min(1).max(20).pattern(/^[A-Za-z0-9]+$/),
  status: Joi.string().optional().valid('active', 'inactive'),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const createPackagingMaterialSchema = Joi.object({
  name: Joi.string().required().min(1).max(255),
  status: Joi.string().optional().valid('active', 'inactive'),
  created_by: Joi.string().optional().uuid(),
});

export const updatePackagingMaterialSchema = Joi.object({
  name: Joi.string().optional().min(1).max(255),
  status: Joi.string().optional().valid('active', 'inactive'),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

export const createPackagingMaterialPurchaseSchema = Joi.object({
  vendor_id: Joi.string().required().uuid(),
  packaging_id: Joi.string().required().uuid(),
  purchase_date: Joi.string().required().pattern(/^\d{4}-\d{2}-\d{2}$/),
  invoice_number: Joi.string().required().min(1).max(50),
  invoice_date: Joi.string().required().pattern(/^\d{4}-\d{2}-\d{2}$/),
  quantity_kg: Joi.number().required().greater(0).precision(3).max(99999999.999),
  empty_bag_weight_kg: Joi.number().required().greater(0).precision(4),
  gsm: Joi.number().optional().allow(null).min(20).max(500).precision(2),
  rate_per_kg: Joi.number().required().greater(0).precision(2),
  gst_percent: Joi.number().required().min(0).max(100).precision(2),
  godown_id: Joi.string().required().uuid(),
  batch_lot_number: Joi.string().optional().allow(null, '').max(100),
  invoice_document_url: Joi.string().optional().allow(null, '').uri().max(2000),
  notes: Joi.string().optional().allow(null, '').max(1000),
  created_by: Joi.string().optional().uuid(),
});

export const updatePackagingMaterialPurchaseSchema = Joi.object({
  vendor_id: Joi.string().optional().uuid(),
  packaging_id: Joi.string().optional().uuid(),
  purchase_date: Joi.string().optional().pattern(/^\d{4}-\d{2}-\d{2}$/),
  invoice_number: Joi.string().optional().min(1).max(50),
  invoice_date: Joi.string().optional().pattern(/^\d{4}-\d{2}-\d{2}$/),
  quantity_kg: Joi.number().optional().greater(0).precision(3).max(99999999.999),
  empty_bag_weight_kg: Joi.number().optional().greater(0).precision(4),
  gsm: Joi.number().optional().allow(null).min(20).max(500).precision(2),
  rate_per_kg: Joi.number().optional().greater(0).precision(2),
  gst_percent: Joi.number().optional().min(0).max(100).precision(2),
  godown_id: Joi.string().optional().uuid(),
  batch_lot_number: Joi.string().optional().allow(null, '').max(100),
  invoice_document_url: Joi.string().optional().allow(null, '').uri().max(2000),
  notes: Joi.string().optional().allow(null, '').max(1000),
  updated_by: Joi.string().optional().uuid(),
  serial_number: Joi.forbidden(),
  bag_count: Joi.forbidden(),
  rate_per_bag: Joi.forbidden(),
  taxable_amount: Joi.forbidden(),
  gst_amount: Joi.forbidden(),
  total_amount: Joi.forbidden(),
}).min(1);

/** Body for PUT /products/:id/rates — set suggested rates per holding capacity as of a date */
export const setProductRatesSchema = Joi.object({
  /** Business date the rates apply to (YYYY-MM-DD) */
  effective_date: Joi.string()
    .required()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .messages({
      'string.pattern.base': 'effective_date must be YYYY-MM-DD',
    }),
  rates: Joi.array()
    .items(
      Joi.object({
        holding_capacity: Joi.number().required().valid(5, 10, 25, 26, 30, 50),
        rate: Joi.number().required().min(0).precision(2),
      })
    )
    .required()
    .min(1),
});

/** Path param holding_capacity for DELETE /products/:id/rates/:holding_capacity */
export const productRateHoldingCapacityParamSchema = Joi.number()
  .integer()
  .required()
  .valid(5, 10, 25, 26, 30, 50);

/** Body for PATCH /products/:id/rates/history/:historyId — correct one historical rate value */
export const updateProductRateHistorySchema = Joi.object({
  rate: Joi.number().required().min(0).precision(2),
});

/** Query for GET /products/:id/rates/history — from/to filter on effective_date */
export const productRateHistoryQuerySchema = Joi.object({
  holding_capacity: Joi.number().optional().valid(5, 10, 25, 26, 30, 50),
  from: Joi.string()
    .optional()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .messages({ 'string.pattern.base': 'from must be YYYY-MM-DD' }),
  to: Joi.string()
    .optional()
    .pattern(/^\d{4}-\d{2}-\d{2}$/)
    .messages({ 'string.pattern.base': 'to must be YYYY-MM-DD' }),
  limit: Joi.number().integer().min(1).max(5000).default(2000),
  offset: Joi.number().integer().min(0).default(0),
});

/** Query params for GET /suggested-rate (product_id, packaging_id) */
export const suggestedRateQuerySchema = Joi.object({
  product_id: Joi.string().required().uuid(),
  packaging_id: Joi.string().required().uuid(),
});

/** Body for PUT /rate-list/terms-and-conditions */
export const updateRateListTermsSchema = Joi.object({
  content: Joi.string().required().trim().min(1).max(20000),
  updated_by: Joi.forbidden(),
});

// Packaging Master — fixed specification only (purchase fields rejected)
export const createPackagingSchema = Joi.object({
  product_id: Joi.string().required().uuid(),
  holding_capacity: Joi.number().required().valid(5, 10, 25, 26, 30, 50),
  packaging_material_id: Joi.string().required().uuid(),
  remarks: Joi.string().optional().allow(null, '').max(500),
  status: Joi.string().optional().valid('active', 'inactive'),
  created_by: Joi.string().optional().uuid(),
  // Rejected legacy fields — use Purchase Packaging Material instead
  packet_type: Joi.forbidden(),
  packaging_vendor_id: Joi.forbidden(),
  ordered_weight: Joi.forbidden(),
  initial_packets: Joi.forbidden(),
  godown_id: Joi.forbidden(),
  empty_bag_weight_kg: Joi.forbidden(),
  empty_bag_rate_per_kg: Joi.forbidden(),
  empty_bag_gst_percent: Joi.forbidden(),
  bill_number: Joi.forbidden(),
  bill_date: Joi.forbidden(),
  packaging_bill_url: Joi.forbidden(),
});

export const updatePackagingSchema = Joi.object({
  holding_capacity: Joi.number().optional().valid(5, 10, 25, 26, 30, 50),
  packaging_material_id: Joi.string().optional().uuid(),
  remarks: Joi.string().optional().allow(null, '').max(500),
  status: Joi.string().optional().valid('active', 'inactive'),
  updated_by: Joi.string().optional().uuid(),
  packet_type: Joi.forbidden(),
  packaging_vendor_id: Joi.forbidden(),
  ordered_weight: Joi.forbidden(),
  empty_bag_weight_kg: Joi.forbidden(),
  empty_bag_rate_per_kg: Joi.forbidden(),
  empty_bag_gst_percent: Joi.forbidden(),
  bill_number: Joi.forbidden(),
  bill_date: Joi.forbidden(),
  packaging_bill_url: Joi.forbidden(),
}).min(1);

// Master Vendor (packaging suppliers) — sales-party-like KYC + enhancements
function validateMasterVendorRegistrationFields(
  value: {
    registration_type?: string;
    business_details?: { pan_number?: string; gst_number?: string };
    gst_number?: string;
  },
  helpers: Joi.CustomHelpers
) {
  const registrationType = value.registration_type;
  if (!registrationType) {
    return value;
  }

  const hasPan = Boolean(value.business_details?.pan_number?.trim());
  const hasGst = Boolean(
    value.business_details?.gst_number?.trim() || value.gst_number?.trim()
  );

  if (registrationType === 'consumer') {
    return value;
  }

  if (registrationType === 'unregistered') {
    if (!hasPan) {
      return helpers.error('custom.masterVendorPanRequired');
    }
    return value;
  }

  // registered → GST and PAN mandatory
  if (!hasGst || !hasPan) {
    return helpers.error('custom.masterVendorGstAndPanRequired');
  }

  return value;
}

const masterVendorRegistrationMessages = {
  'custom.masterVendorGstAndPanRequired':
    'Registered master vendors require both GST and PAN in business_details',
  'custom.masterVendorPanRequired':
    'Unregistered master vendors require PAN in business_details',
};

const masterVendorContactPersonsSchema = Joi.array()
  .items(
    Joi.object({
      name: Joi.string().required().min(2).max(255),
      phones: Joi.array().items(Joi.string().max(20)).required().min(1),
      emails: Joi.array().items(Joi.string().email().allow('', null)).optional(),
    })
  )
  .min(1);

export const createMasterVendorSchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255),
  /** Legacy alias for business_name */
  name: Joi.string().optional().min(2).max(255),
  contact_persons: masterVendorContactPersonsSchema.required(),
  address: addressSchema.required(),
  business_details: businessDetailsSchema.required(),
  gst_number: Joi.string().optional().allow(null, '').max(50),
  registration_type: Joi.string()
    .required()
    .valid('registered', 'unregistered', 'consumer'),
  bank_details: bankDetailsSchema.optional(),
  status: Joi.string().optional().valid('active', 'inactive', 'blacklisted'),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  kyc_verification_details: kycVerificationDetailsSchema,
  credit_period_days: Joi.number().integer().min(0).optional().allow(null),
  credit_limit: Joi.number().min(0).optional().allow(null),
  opening_balance: Joi.number().optional().allow(null),
  address_locked: Joi.boolean().optional(),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
  created_by: Joi.string().optional().uuid(),
})
  .or('business_name', 'name')
  .custom(validateMasterVendorRegistrationFields)
  .messages(masterVendorRegistrationMessages);

export const updateMasterVendorSchema = Joi.object({
  business_name: Joi.string().optional().min(2).max(255),
  name: Joi.string().optional().min(2).max(255),
  contact_persons: masterVendorContactPersonsSchema.optional(),
  address: addressSchema.optional(),
  business_details: businessDetailsSchema.optional(),
  gst_number: Joi.string().optional().allow(null, '').max(50),
  registration_type: Joi.string()
    .optional()
    .valid('registered', 'unregistered', 'consumer'),
  bank_details: bankDetailsSchema.optional(),
  status: Joi.string().optional().valid('active', 'inactive', 'blacklisted'),
  is_active: Joi.boolean().optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  kyc_verification_details: kycVerificationDetailsSchema,
  credit_period_days: Joi.number().integer().min(0).optional().allow(null),
  credit_limit: Joi.number().min(0).optional().allow(null),
  opening_balance: Joi.number().optional().allow(null),
  address_locked: Joi.boolean().optional(),
  force_address_update: Joi.boolean().optional(),
  google_location_link: Joi.string().optional().allow(null, '').max(500),
  updated_by: Joi.string().optional().uuid(),
})
  .custom(validateMasterVendorRegistrationFields)
  .messages(masterVendorRegistrationMessages)
  .min(1);

/** @deprecated Use createMasterVendorSchema */
export const createPackagingVendorSchema = createMasterVendorSchema;
/** @deprecated Use updateMasterVendorSchema */
export const updatePackagingVendorSchema = updateMasterVendorSchema;

// Godown validation schemas (contact_persons matches vendors)
export const createGodownSchema = Joi.object({
  name: Joi.string().required().trim().max(255),
  gst_number: Joi.string().optional().allow(null, '').length(15).uppercase(),
  address: addressSchema.required(),
  google_maps_link: Joi.string().trim().max(2048).optional().allow(null, ''),
  contact_persons: Joi.array()
    .items(
      Joi.object({
        name: Joi.string().required().min(2).max(255),
        phones: Joi.array().items(Joi.string().max(20)).required().min(1),
        emails: Joi.array().items(Joi.string().email().allow('', null)).optional(),
      })
    )
    .required()
    .min(1),
  is_active: Joi.boolean().optional(),
  created_by: Joi.string().optional().uuid(),
});

export const updateGodownSchema = Joi.object({
  name: Joi.string().optional().trim().max(255),
  gst_number: Joi.string().optional().allow(null, '').length(15).uppercase(),
  address: addressSchema.optional(),
  google_maps_link: Joi.string().trim().max(2048).optional().allow(null, ''),
  contact_persons: Joi.array()
    .items(
      Joi.object({
        name: Joi.string().required().min(2).max(255),
        phones: Joi.array().items(Joi.string().max(20)).required().min(1),
        emails: Joi.array().items(Joi.string().email().allow('', null)).optional(),
      })
    )
    .min(1)
    .optional(),
  is_active: Joi.boolean().optional(),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Batch validation schemas (Stage 1: Recipe attachment)
export const createBatchSchema = Joi.object({
  godown_id: Joi.string().required().uuid(),
  recipe_id: Joi.string().required().uuid(),
  quantity: Joi.number().required().min(0.01).precision(2),
  batch_number: Joi.string().optional().max(255),
  status: Joi.string().optional().valid('planned', 'in_progress', 'recipe_attached', 'ready_to_pack', 'packaged', 'completed', 'cancelled'),
  created_by: Joi.string().optional().uuid(),
});

export const updateBatchSchema = Joi.object({
  status: Joi.string().optional().valid('planned', 'in_progress', 'recipe_attached', 'ready_to_pack', 'packaged', 'completed', 'cancelled'),
  quantity: Joi.number().optional().min(0.01).precision(2),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Batch Product validation schemas (Stage 2)
export const createBatchProductSchema = Joi.object({
  product_id: Joi.string().required().uuid(),
  cost: Joi.number().optional().min(0).precision(2).allow(null),
  created_by: Joi.string().optional().uuid(),
});

// Batch Packaging validation schemas (Stage 3)
export const createBatchPackagingSchema = Joi.object({
  product_id: Joi.string().required().uuid(),
  packaging_id: Joi.string().required().uuid(),
  quantity: Joi.number().required().min(0.01).precision(2),
  created_by: Joi.string().optional().uuid(),
});

// Quality parameters (batch / inward slip / product)
const optionalNullableUuid = Joi.alternatives()
  .try(Joi.string().uuid(), Joi.valid(null, ''))
  .optional();

const optionalNullableParamSpec = Joi.string().optional().allow(null, '').max(2000);

export const listParametersQuerySchema = Joi.object({
  sauda_id: Joi.string().optional().uuid(),
  batch_id: Joi.string().optional().uuid(),
  product_id: Joi.string().optional().uuid(),
  inward_slip_pass_id: Joi.string().optional().uuid(),
});

export const createParameterSchema = Joi.object({
  sauda_id: optionalNullableUuid,
  inward_slip_pass_id: optionalNullableUuid,
  product_id: optionalNullableUuid,
  batch_id: optionalNullableUuid,
  purity: optionalNullableParamSpec,
  natural_admixture: optionalNullableParamSpec,
  average_grain_length: optionalNullableParamSpec,
  moisture: optionalNullableParamSpec,
  broken_grain: optionalNullableParamSpec,
  damage_discolour_grain: optionalNullableParamSpec,
  immature_grains: optionalNullableParamSpec,
  whiteness: optionalNullableParamSpec,
  foreign_matter: optionalNullableParamSpec,
  black_grains: optionalNullableParamSpec,
  created_by: Joi.string().optional().uuid(),
});

export const updateParameterSchema = Joi.object({
  sauda_id: optionalNullableUuid,
  inward_slip_pass_id: optionalNullableUuid,
  product_id: optionalNullableUuid,
  batch_id: optionalNullableUuid,
  purity: optionalNullableParamSpec,
  natural_admixture: optionalNullableParamSpec,
  average_grain_length: optionalNullableParamSpec,
  moisture: optionalNullableParamSpec,
  broken_grain: optionalNullableParamSpec,
  damage_discolour_grain: optionalNullableParamSpec,
  immature_grains: optionalNullableParamSpec,
  whiteness: optionalNullableParamSpec,
  foreign_matter: optionalNullableParamSpec,
  black_grains: optionalNullableParamSpec,
  updated_by: Joi.string().optional().uuid(),
}).min(1);

// Packets Inventory validation schemas
export const createPacketsInventorySchema = Joi.object({
  godown_id: Joi.string().required().uuid(),
  packaging_id: Joi.string().required().uuid(),
  available_quantity: Joi.number().required().integer().min(0),
  created_by: Joi.string().optional().uuid(),
});

export const updatePacketsInventorySchema = Joi.object({
  available_quantity: Joi.number().optional().integer().min(0),
  updated_by: Joi.string().optional().uuid(),
}).min(1);

/** Additional addresses per vendor (table vendor_sites); shape matches vendors.address */
export const createVendorSiteSchema = Joi.object({
  vendor_id: Joi.string().required().uuid(),
  name: Joi.string().optional().allow(null, '').max(255),
  address: addressSchema.required(),
  google_location_link: Joi.string().optional().allow(null, '').max(2000),
  is_active: Joi.boolean().optional(),
});

export const updateVendorSiteSchema = Joi.object({
  name: Joi.string().optional().allow(null, '').max(255),
  address: addressSchema.optional(),
  google_location_link: Joi.string().optional().allow(null, '').max(2000),
  is_active: Joi.boolean().optional(),
}).min(1);

/** Additional addresses per sales party (table sales_party_sites); shape matches sales_parties.address */
export const createSalesPartySiteSchema = Joi.object({
  sales_party_id: Joi.string().required().uuid(),
  name: Joi.string().optional().allow(null, '').max(255),
  address: addressSchema.required(),
  google_location_link: Joi.string().optional().allow(null, '').max(2000),
  is_active: Joi.boolean().optional(),
});

export const updateSalesPartySiteSchema = Joi.object({
  name: Joi.string().optional().allow(null, '').max(255),
  address: addressSchema.optional(),
  google_location_link: Joi.string().optional().allow(null, '').max(2000),
  is_active: Joi.boolean().optional(),
}).min(1);

const driverLicenseSchema = Joi.string()
  .required()
  .trim()
  .min(5)
  .max(50)
  .pattern(/^[A-Za-z0-9\-/\s]+$/, 'driving license number');

const driverPhoneSchema = Joi.string()
  .required()
  .custom((value, helpers) => {
    const digits = value.replace(/\D/g, '');
    if ((digits.startsWith('91') && digits.length === 12) || digits.length === 10) {
      return value;
    }
    return helpers.error('string.pattern.base', { name: 'phone' });
  }, 'Indian phone validation');

const optionalDriverLicenseSchema = Joi.string()
  .trim()
  .min(5)
  .max(50)
  .pattern(/^[A-Za-z0-9\-/\s]+$/, 'driving license number');

const driverVerifyDobSchema = Joi.string()
  .optional()
  .allow(null, '')
  .custom((value, helpers) => {
    if (value === null || value === undefined || String(value).trim() === '') {
      return undefined;
    }
    const normalized = normalizeDriverDobForSurepass(value);
    if (!normalized) {
      return helpers.error('any.invalid');
    }
    return normalized;
  }, 'driver DOB normalization');

export const verifyDriverSchema = Joi.object({
  license_number: optionalDriverLicenseSchema.optional(),
  id_number: optionalDriverLicenseSchema.optional(),
  dob: driverVerifyDobSchema,
  date_of_birth: driverVerifyDobSchema,
  driver_id: uuidSchema.optional(),
  entity_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'driver', 'vehicle'),
  entity_id: uuidSchema.optional(),
  persist_entity_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'driver', 'vehicle'),
  persist_entity_id: uuidSchema.optional(),
}).or('license_number', 'id_number');

/** Saved-driver verify: licence defaults to stored value on the record. */
export const verifyDriverByIdSchema = Joi.object({
  license_number: optionalDriverLicenseSchema.optional(),
  id_number: optionalDriverLicenseSchema.optional(),
  dob: driverVerifyDobSchema,
  date_of_birth: driverVerifyDobSchema,
});

export const rcChallanDetailsSchema = Joi.object({
  rc_number: Joi.string().required().trim().min(4).max(20),
  chassis_number: Joi.string().required().trim().min(5).max(30),
  engine_number: Joi.string().required().trim().min(3).max(30),
  state_only: Joi.boolean().optional().default(false),
  state_portal: Joi.array().items(Joi.string().trim().uppercase().length(2)).optional(),
  entity_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'driver', 'vehicle'),
  entity_id: uuidSchema.optional(),
  persist_entity_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'driver', 'vehicle'),
  persist_entity_id: uuidSchema.optional(),
});

export const rcFullSchema = Joi.object({
  id_number: Joi.string().required().trim().uppercase().min(4).max(20),
  state_only: Joi.boolean().optional().default(false),
  state_portal: Joi.array().items(Joi.string().trim().uppercase().length(2)).optional(),
  entity_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'driver', 'vehicle'),
  entity_id: uuidSchema.optional(),
  persist_entity_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'driver', 'vehicle'),
  persist_entity_id: uuidSchema.optional(),
});

const driverOptionalDateSchema = Joi.string().optional().allow(null, '').isoDate();

export const createDriverSchema = Joi.object({
  license_number: driverLicenseSchema,
  phone: driverPhoneSchema,
  name: Joi.string().optional().allow(null, '').min(1).max(255),
  date_of_birth: driverOptionalDateSchema,
  license_expires_at: driverOptionalDateSchema,
  doe: driverOptionalDateSchema,
  transport_license_expires_at: Joi.string().optional().allow(null, ''),
  transport_doe: Joi.string().optional().allow(null, ''),
  father_or_husband_name: Joi.string().optional().allow(null, '').max(255),
  state: Joi.string().optional().allow(null, '').max(100),
  city_name: Joi.string().optional().allow(null, '').max(255),
  address: Joi.string().optional().allow(null, '').max(2000),
  pincode: Joi.string().optional().allow(null, '').max(10),
  gender: Joi.string().optional().allow(null, '').max(10),
  profile_image: Joi.string().optional().allow(null, ''),
  vehicle_classes: Joi.array().items(Joi.string().trim().max(20)).optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  verification_details: Joi.any().optional().allow(null),
  is_active: Joi.boolean().optional(),
});

export const updateDriverSchema = Joi.object({
  license_number: driverLicenseSchema.optional(),
  phone: driverPhoneSchema.optional(),
  name: Joi.string().optional().allow(null, '').min(1).max(255),
  date_of_birth: driverOptionalDateSchema,
  license_expires_at: driverOptionalDateSchema,
  doe: driverOptionalDateSchema,
  transport_license_expires_at: Joi.string().optional().allow(null, ''),
  transport_doe: Joi.string().optional().allow(null, ''),
  father_or_husband_name: Joi.string().optional().allow(null, '').max(255),
  state: Joi.string().optional().allow(null, '').max(100),
  city_name: Joi.string().optional().allow(null, '').max(255),
  address: Joi.string().optional().allow(null, '').max(2000),
  pincode: Joi.string().optional().allow(null, '').max(10),
  gender: Joi.string().optional().allow(null, '').max(10),
  profile_image: Joi.string().optional().allow(null, ''),
  vehicle_classes: Joi.array().items(Joi.string().trim().max(20)).optional(),
  is_verified: Joi.boolean().optional(),
  verified_at: Joi.string().optional().allow(null, ''),
  verification_details: Joi.any().optional().allow(null),
  is_active: Joi.boolean().optional(),
}).min(1);

// =====================================================
// Expense Module Validation Schemas
// =====================================================

// Expense Category schemas
export const createExpenseCategorySchema = Joi.object({
  name: Joi.string().required().min(1).max(100),
  code: Joi.string().optional().min(1).max(10).uppercase().pattern(/^[A-Z0-9]+$/), // Optional - auto-generated from name
  description: Joi.string().optional().allow(null, ''),
});

export const updateExpenseCategorySchema = Joi.object({
  name: Joi.string().optional().min(1).max(100),
  code: Joi.string().optional().min(1).max(10).uppercase().pattern(/^[A-Z0-9]+$/),
  description: Joi.string().optional().allow(null, ''),
  is_active: Joi.boolean().optional(),
}).min(1);

// Expense Line schema
const expenseLineTransportBreakdownItemSchema = Joi.object({
  charge_kind: Joi.string().required().max(50),
  label: Joi.string().required().max(255),
  amount: Joi.number().required().min(0),
});

const expenseLineSchema = Joi.object({
  line_number: Joi.number().integer().positive().required(),
  description: Joi.string().required().min(1),
  quantity: Joi.number().optional().allow(null),
  unit: Joi.string().optional().allow(null, '').max(20),
  rate: Joi.number().optional().allow(null),
  amount: Joi.number().required().min(0),
  reference_number: Joi.string().optional().allow(null, '').max(100),
  reference_date: Joi.string().optional().allow(null, '').isoDate(),
  vehicle_number: Joi.string().optional().allow(null, '').max(50),
  from_location: Joi.string().optional().allow(null, '').max(100),
  to_location: Joi.string().optional().allow(null, '').max(100),
  linked_entity_type: Joi.string().optional().allow(null, '').max(50),
  linked_entity_id: Joi.string().uuid().optional().allow(null, ''),
  transport_charge_breakdown: Joi.array()
    .items(expenseLineTransportBreakdownItemSchema)
    .max(50)
    .optional(),
});

// Expense Overhead schema
const expenseOverheadSchema = Joi.object({
  charge_name: Joi.string().required().min(1).max(100),
  charge_amount: Joi.number().required().min(0),
});

// Expense Entity Link schema
const expenseEntityLinkSchema = Joi.object({
  entity_type: Joi.string().required().min(1).max(50),
  entity_id: Joi.string().uuid().required(),
});

// Create Expense schema
export const createExpenseSchema = Joi.object({
  expense_category_id: Joi.string().uuid().required(),
  financial_year: Joi.string().optional().allow(null, '').max(10),
  expense_date: Joi.string().isoDate().required(),
  
  payee_type: Joi.string().required().valid('vendor', 'broker', 'transporter', 'employee', 'other'),
  payee_id: Joi.string().uuid().optional().allow(null, ''),
  payee_name: Joi.string().required().min(1).max(200),
  payee_gst_number: Joi.string().optional().allow(null, '').max(15),
  payee_bank_name: Joi.string().optional().allow(null, '').max(100),
  payee_account_number: Joi.string().optional().allow(null, '').max(50),
  payee_ifsc: Joi.string().optional().allow(null, '').max(11),
  payee_branch: Joi.string().optional().allow(null, '').max(100),
  
  taxable_amount: Joi.number().optional().allow(null).min(0),
  cgst_amount: Joi.number().optional().allow(null).min(0),
  sgst_amount: Joi.number().optional().allow(null).min(0),
  igst_amount: Joi.number().optional().allow(null).min(0),
  
  notes: Joi.string().optional().allow(null, ''),
  
  lines: Joi.array().items(expenseLineSchema).optional(),
  overheads: Joi.array().items(expenseOverheadSchema).optional(),
  entity_links: Joi.array().items(expenseEntityLinkSchema).optional(),
});

// Update Expense schema
export const updateExpenseSchema = Joi.object({
  expense_category_id: Joi.string().uuid().optional(),
  expense_date: Joi.string().isoDate().optional(),
  
  payee_type: Joi.string().optional().valid('vendor', 'broker', 'transporter', 'employee', 'other'),
  payee_id: Joi.string().uuid().optional().allow(null, ''),
  payee_name: Joi.string().optional().min(1).max(200),
  payee_gst_number: Joi.string().optional().allow(null, '').max(15),
  payee_bank_name: Joi.string().optional().allow(null, '').max(100),
  payee_account_number: Joi.string().optional().allow(null, '').max(50),
  payee_ifsc: Joi.string().optional().allow(null, '').max(11),
  payee_branch: Joi.string().optional().allow(null, '').max(100),
  
  taxable_amount: Joi.number().optional().allow(null).min(0),
  cgst_amount: Joi.number().optional().allow(null).min(0),
  sgst_amount: Joi.number().optional().allow(null).min(0),
  igst_amount: Joi.number().optional().allow(null).min(0),
  
  notes: Joi.string().optional().allow(null, ''),
  
  lines: Joi.array().items(expenseLineSchema).optional(),
  overheads: Joi.array().items(expenseOverheadSchema).optional(),
  entity_links: Joi.array().items(expenseEntityLinkSchema).optional(),
}).min(1);

export const replenishmentPreviewSchema = Joi.object({
  godown_id: Joi.string().uuid().required(),
  sales_sauda_ids: Joi.array().items(Joi.string().uuid()).optional().default([]),
  mode: Joi.string().valid('recommend_truck', 'fill_truck').required(),
  truck_tonnes: Joi.number()
    .positive()
    .when('mode', {
      is: 'fill_truck',
      then: Joi.required(),
      otherwise: Joi.optional(),
    }),
  trend_window_days: Joi.number().integer().min(1).max(365).optional(),
  safety_days: Joi.number().integer().min(0).max(90).optional(),
});

export const createReplenishmentPlanSchema = replenishmentPreviewSchema.keys({
  notes: Joi.string().allow(null, '').max(2000).optional(),
});

export const replenishmentStockQuerySchema = Joi.object({
  godown_id: Joi.string().uuid().required(),
  brand_id: Joi.string().uuid().optional(),
});

export const replenishmentLedgerQuerySchema = Joi.object({
  godown_id: Joi.string().uuid().required(),
  product_id: Joi.string().uuid().optional(),
  source_type: Joi.string()
    .valid('purchase_inward', 'sales_dispatch', 'sale_return', 'adjustment', 'godown_transfer')
    .optional(),
  from_date: Joi.string().optional().empty(['', null]).isoDate(),
  to_date: Joi.string().optional().empty(['', null]).isoDate(),
  date_basis: Joi.string().valid('document', 'created_at').optional().default('document'),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(200).optional(),
});

export const replenishmentStockVoucherQuerySchema = Joi.object({
  godown_id: Joi.string().uuid().required(),
  from_date: Joi.string().required().isoDate(),
  to_date: Joi.string().required().isoDate(),
  product_id: Joi.string().uuid().optional(),
  packaging_id: Joi.string().uuid().optional(),
}).custom((value, helpers) => {
  const from = String(value.from_date).trim().slice(0, 10);
  const to = String(value.to_date).trim().slice(0, 10);
  if (from > to) {
    return helpers.message({ custom: 'from_date must be on or before to_date' });
  }
  value.from_date = from;
  value.to_date = to;
  return value;
});

export const replaceTruckSizesSchema = Joi.object({
  sizes: Joi.array()
    .items(
      Joi.object({
        tonnes: Joi.number().positive().required(),
        label: Joi.string().max(50).optional().allow('', null),
        sort_order: Joi.number().integer().min(0).optional(),
        is_active: Joi.boolean().optional(),
      })
    )
    .min(1)
    .required(),
});

const gstin15Schema = Joi.string()
  .trim()
  .uppercase()
  .length(15)
  .pattern(/^[0-9]{2}[A-Z0-9]{13}$/)
  .required()
  .messages({ 'string.pattern.base': 'gstin must be a valid 15-character GSTIN' });

export const gstr1PeriodQuerySchema = Joi.object({
  gstin: gstin15Schema,
  month: Joi.string()
    .trim()
    .pattern(/^\d{4}-(0[1-9]|1[0-2])$/)
    .required()
    .messages({ 'string.pattern.base': 'month must be YYYY-MM' }),
});

const gstr1ExempBucketSchema = Joi.string().valid(
  'inter_registered',
  'intra_registered',
  'inter_unregistered',
  'intra_unregistered'
);

export const gstr1DispatchDetailsQuerySchema = gstr1PeriodQuerySchema.keys({
  section: Joi.string()
    .valid('all', 'exemp', 'hsn_b2b', 'hsn_b2c', 'docs')
    .optional()
    .default('all'),
  exemp_bucket: gstr1ExempBucketSchema.when('section', {
    is: 'exemp',
    then: Joi.optional(),
    otherwise: Joi.forbidden(),
  }),
  hsn: Joi.string()
    .trim()
    .max(20)
    .when('section', {
      is: Joi.valid('hsn_b2b', 'hsn_b2c'),
      then: Joi.optional(),
      otherwise: Joi.forbidden(),
    }),
});


