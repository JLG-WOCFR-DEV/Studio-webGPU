// Three.js r185 - Node System

// global
diagnostic( off, derivative_uniformity );


// structs

struct OutputStruct {
	@location( 0 ) color: vec4<f32>
};
var<private> output : OutputStruct;

// uniforms
@binding( 1 ) @group( 1 ) var nodeUniform25_sampler : sampler;
@binding( 2 ) @group( 1 ) var nodeUniform25 : texture_2d<f32>;
@binding( 3 ) @group( 1 ) var nodeUniform27_sampler : sampler;
@binding( 4 ) @group( 1 ) var nodeUniform27 : texture_2d<f32>;
@binding( 5 ) @group( 1 ) var nodeUniform37_sampler : sampler;
@binding( 6 ) @group( 1 ) var nodeUniform37 : texture_2d<f32>;

struct objectStruct {
	nodeUniform0 : vec3<f32>,
	nodeUniform1 : f32,
	nodeUniform2 : f32,
	nodeUniform3 : f32,
	nodeUniform5 : mat3x3<f32>,
	nodeUniform6 : f32,
	nodeUniform7 : vec3<f32>,
	nodeUniform8 : f32,
	nodeUniform9 : f32,
	nodeUniform10 : f32,
	nodeUniform11 : f32,
	nodeUniform12 : vec3<f32>,
	nodeUniform13 : f32,
	nodeUniform14 : vec3<f32>,
	nodeUniform15 : f32,
	nodeUniform18 : mat4x4<f32>,
	nodeUniform19 : f32,
	nodeUniform21 : f32,
	nodeUniform22 : f32,
	nodeUniform24 : mat4x4<f32>,
	nodeUniform26 : vec2<f32>,
	nodeUniform32 : f32,
	nodeUniform33 : mat4x4<f32>,
	nodeUniform35 : f32,
	nodeUniform36 : f32,
	nodeUniform38 : f32
};
@binding( 0 ) @group( 1 )
var<uniform> object : objectStruct;

struct renderStruct {
	nodeUniform20 : f32,
	cameraProjectionMatrix : mat4x4<f32>,
	cameraViewMatrix : mat4x4<f32>,
	nodeUniform30 : vec3<f32>,
	nodeUniform31 : vec3<f32>,
	nodeUniform28 : vec3<f32>,
	nodeUniform29 : vec3<f32>,
	cameraWorldMatrix : mat4x4<f32>,
	cameraPosition : vec3<f32>
};
@binding( 0 ) @group( 0 )
var<uniform> render : renderStruct;

// vars
var<private> DiffuseColor : vec4<f32>;
var<private> Metalness : f32;
var<private> Roughness : f32;
var<private> normalViewGeometry : vec3<f32>;
var<private> nodeVar0 : vec3<f32>;
var<private> IOR : f32;
var<private> SpecularColor : vec3<f32>;
var<private> nodeVar1 : f32;
var<private> SpecularColorBlended : vec3<f32>;
var<private> SpecularF90 : f32;
var<private> DiffuseContribution : vec3<f32>;
var<private> Transmission : f32;
var<private> Thickness : f32;
var<private> AttenuationDistance : f32;
var<private> AttenuationColor : vec3<f32>;
var<private> Dispersion : f32;
var<private> EmissiveColor : vec3<f32>;
var<private> Output : vec4<f32>;
var<private> nodeVar2 : vec4<f32>;
var<private> nodeVar3 : vec3<f32>;
var<private> normalView : vec3<f32>;
var<private> normalWorld : vec3<f32>;
var<private> nodeVar4 : vec3<f32>;
var<private> nodeVar5 : vec3<f32>;
var<private> nodeVar6 : f32;
var<private> nodeVar7 : vec3<f32>;
var<private> nodeVar8 : vec4<f32>;
var<private> nodeVar9 : vec2<f32>;
var<private> nodeVar10 : f32;
var<private> nodeVar11 : vec4<f32>;
var<private> nodeVar12 : vec2<f32>;
var<private> nodeVar13 : vec2<f32>;
var<private> nodeVar14 : f32;
var<private> nodeVar15 : vec2<f32>;
var<private> nodeVar16 : f32;
var<private> nodeVar17 : f32;
var<private> nodeVar18 : f32;
var<private> nodeVar19 : vec4<f32>;
var<private> nodeVar20 : f32;
var<private> nodeVar21 : f32;
var<private> nodeVar22 : vec4<f32>;
var<private> nodeVar23 : f32;
var<private> nodeVar24 : vec4<f32>;
var<private> nodeVar25 : vec4<f32>;
var<private> nodeVar26 : vec4<f32>;
var<private> nodeVar27 : vec2<f32>;
var<private> nodeVar28 : vec2<f32>;
var<private> nodeVar29 : f32;
var<private> nodeVar30 : vec2<f32>;
var<private> nodeVar31 : f32;
var<private> nodeVar32 : f32;
var<private> nodeVar33 : f32;
var<private> nodeVar34 : vec4<f32>;
var<private> nodeVar35 : f32;
var<private> nodeVar36 : f32;
var<private> nodeVar37 : vec4<f32>;
var<private> nodeVar38 : f32;
var<private> nodeVar39 : vec4<f32>;
var<private> nodeVar40 : vec4<f32>;
var<private> nodeVar41 : vec4<f32>;
var<private> nodeVar42 : vec4<f32>;
var<private> nodeVar43 : vec4<f32>;
var<private> nodeVar44 : f32;
var<private> nodeVar45 : f32;
var<private> nodeVar46 : vec3<f32>;
var<private> nodeVar47 : vec4<f32>;
var<private> nodeVar48 : vec4<f32>;
var<private> nodeVar49 : vec3<f32>;
var<private> nodeVar50 : vec3<f32>;
var<private> nodeVar51 : f32;
var<private> nodeVar52 : vec3<f32>;
var<private> nodeVar53 : vec3<f32>;
var<private> directDiffuse : vec3<f32>;
var<private> nodeVar54 : vec3<f32>;
var<private> nodeVar55 : vec3<f32>;
var<private> nodeVar56 : vec3<f32>;
var<private> directSpecular : vec3<f32>;
var<private> positionViewDirection : vec3<f32>;
var<private> nodeVar57 : vec3<f32>;
var<private> nodeVar58 : f32;
var<private> nodeVar59 : f32;
var<private> nodeVar60 : f32;
var<private> nodeVar61 : vec4<f32>;
var<private> nodeVar62 : vec4<f32>;
var<private> nodeVar63 : vec3<f32>;
var<private> nodeVar64 : f32;
var<private> nodeVar65 : f32;
var<private> nodeVar66 : vec3<f32>;
var<private> nodeVar67 : vec3<f32>;
var<private> nodeVar68 : vec3<f32>;
var<private> irradiance : vec3<f32>;
var<private> nodeVar69 : vec3<f32>;
var<private> radiance : vec3<f32>;
var<private> nodeVar70 : f32;
var<private> nodeVar71 : f32;
var<private> nodeVar72 : f32;
var<private> nodeVar73 : vec3<f32>;
var<private> nodeVar74 : f32;
var<private> nodeVar75 : f32;
var<private> nodeVar76 : f32;
var<private> nodeVar77 : vec2<f32>;
var<private> nodeVar78 : vec4<f32>;
var<private> nodeVar79 : vec3<f32>;
var<private> nodeVar80 : f32;
var<private> nodeVar81 : f32;
var<private> nodeVar82 : f32;
var<private> nodeVar83 : f32;
var<private> nodeVar84 : f32;
var<private> nodeVar85 : vec2<f32>;
var<private> nodeVar86 : vec4<f32>;
var<private> nodeVar87 : vec3<f32>;
var<private> nodeVar88 : vec3<f32>;
var<private> iblIrradiance : vec3<f32>;
var<private> nodeVar89 : f32;
var<private> nodeVar90 : f32;
var<private> nodeVar91 : f32;
var<private> nodeVar92 : f32;
var<private> nodeVar93 : f32;
var<private> nodeVar94 : f32;
var<private> nodeVar95 : vec2<f32>;
var<private> nodeVar96 : vec4<f32>;
var<private> nodeVar97 : vec3<f32>;
var<private> nodeVar98 : f32;
var<private> nodeVar99 : f32;
var<private> nodeVar100 : f32;
var<private> nodeVar101 : f32;
var<private> nodeVar102 : f32;
var<private> nodeVar103 : vec2<f32>;
var<private> nodeVar104 : vec4<f32>;
var<private> nodeVar105 : vec3<f32>;
var<private> nodeVar106 : vec3<f32>;
var<private> nodeVar107 : vec3<f32>;
var<private> nodeVar108 : vec3<f32>;
var<private> nodeVar109 : vec3<f32>;
var<private> indirectDiffuse : vec3<f32>;
var<private> nodeVar110 : vec3<f32>;
var<private> singleScatteringDielectric : vec3<f32>;
var<private> multiScatteringDielectric : vec3<f32>;
var<private> singleScatteringMetallic : vec3<f32>;
var<private> multiScatteringMetallic : vec3<f32>;
var<private> nodeVar111 : f32;
var<private> nodeVar112 : vec4<f32>;
var<private> nodeVar113 : vec3<f32>;
var<private> nodeVar114 : f32;
var<private> nodeVar115 : vec3<f32>;
var<private> nodeVar116 : vec3<f32>;
var<private> nodeVar117 : vec3<f32>;
var<private> nodeVar118 : vec3<f32>;
var<private> nodeVar119 : vec3<f32>;
var<private> nodeVar120 : vec3<f32>;
var<private> nodeVar121 : vec3<f32>;
var<private> nodeVar122 : f32;
var<private> nodeVar123 : f32;
var<private> nodeVar124 : f32;
var<private> nodeVar125 : vec3<f32>;
var<private> nodeVar126 : vec3<f32>;
var<private> nodeVar127 : vec3<f32>;
var<private> nodeVar128 : vec3<f32>;
var<private> nodeVar129 : vec3<f32>;
var<private> nodeVar130 : vec3<f32>;
var<private> nodeVar131 : f32;
var<private> nodeVar132 : vec4<f32>;
var<private> nodeVar133 : vec3<f32>;
var<private> nodeVar134 : f32;
var<private> nodeVar135 : vec3<f32>;
var<private> nodeVar136 : vec3<f32>;
var<private> nodeVar137 : vec3<f32>;
var<private> nodeVar138 : vec3<f32>;
var<private> nodeVar139 : vec3<f32>;
var<private> nodeVar140 : vec3<f32>;
var<private> nodeVar141 : vec3<f32>;
var<private> nodeVar142 : f32;
var<private> nodeVar143 : f32;
var<private> nodeVar144 : f32;
var<private> nodeVar145 : vec3<f32>;
var<private> nodeVar146 : vec3<f32>;
var<private> nodeVar147 : vec3<f32>;
var<private> nodeVar148 : vec3<f32>;
var<private> nodeVar149 : vec3<f32>;
var<private> nodeVar150 : vec3<f32>;
var<private> nodeVar151 : vec3<f32>;
var<private> nodeVar152 : vec3<f32>;
var<private> nodeVar153 : vec3<f32>;
var<private> nodeVar154 : vec3<f32>;
var<private> nodeVar155 : vec3<f32>;
var<private> nodeVar156 : vec3<f32>;
var<private> nodeVar157 : vec3<f32>;
var<private> nodeVar158 : vec3<f32>;
var<private> nodeVar159 : vec3<f32>;
var<private> nodeVar160 : vec3<f32>;
var<private> nodeVar161 : vec3<f32>;
var<private> nodeVar162 : vec3<f32>;
var<private> nodeVar163 : vec3<f32>;
var<private> indirectSpecular : vec3<f32>;
var<private> nodeVar164 : vec3<f32>;
var<private> nodeVar165 : vec3<f32>;
var<private> ambientOcclusion : f32;
var<private> nodeVar166 : vec3<f32>;
var<private> nodeVar167 : f32;
var<private> nodeVar168 : f32;
var<private> nodeVar169 : f32;
var<private> nodeVar170 : f32;
var<private> nodeVar171 : f32;
var<private> nodeVar172 : f32;
var<private> nodeVar173 : f32;
var<private> nodeVar174 : f32;
var<private> nodeVar175 : f32;
var<private> nodeVar176 : f32;
var<private> nodeVar177 : f32;
var<private> nodeVar178 : vec3<f32>;
var<private> totalDiffuse : vec3<f32>;
var<private> nodeVar179 : vec3<f32>;
var<private> nodeVar180 : vec4<f32>;
var<private> totalSpecular : vec3<f32>;
var<private> nodeVar181 : vec3<f32>;
var<private> outgoingLight : vec3<f32>;
var<private> nodeVar182 : vec3<f32>;
var<private> nodeVar183 : vec4<f32>;

// codes
fn mx_floor ( x : f32 ) -> i32 {

	var nodeVar0 : f32;

	nodeVar0 = x;

	return i32( floor( nodeVar0 ) );

}

fn mx_fade ( t : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = t;

	return ( ( ( nodeVar0 * nodeVar0 ) * nodeVar0 ) * ( ( nodeVar0 * ( ( nodeVar0 * 6.0 ) - 15.0 ) ) + 10.0 ) );

}

fn mx_rotl32 ( x : u32, k : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : u32;

	nodeVar0 = k;
	nodeVar1 = x;

	return ( ( nodeVar1 << u32( nodeVar0 ) ) | ( nodeVar1 >> u32( ( 32 - nodeVar0 ) ) ) );

}

fn mx_bjfinal ( a : u32, b : u32, c : u32 ) -> u32 {

	var nodeVar0 : u32;
	var nodeVar1 : u32;
	var nodeVar2 : u32;

	nodeVar0 = c;
	nodeVar1 = b;
	nodeVar2 = a;
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - mx_rotl32( nodeVar1, 14 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - mx_rotl32( nodeVar0, 11 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - mx_rotl32( nodeVar2, 25 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - mx_rotl32( nodeVar1, 16 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - mx_rotl32( nodeVar0, 4 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - mx_rotl32( nodeVar2, 14 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - mx_rotl32( nodeVar1, 24 ) );

	return nodeVar0;

}

fn mx_hash_int_2 ( x : i32, y : i32, z : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : u32;
	var nodeVar6 : u32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = 3u;
	nodeVar4 = 0u;
	nodeVar5 = 0u;
	nodeVar6 = 0u;
	nodeVar6 = ( ( 3735928559u + ( nodeVar3 << 2u ) ) + 13u );
	nodeVar5 = nodeVar6;
	nodeVar4 = nodeVar5;
	nodeVar4 = ( nodeVar4 + u32( nodeVar2 ) );
	nodeVar5 = ( nodeVar5 + u32( nodeVar1 ) );
	nodeVar6 = ( nodeVar6 + u32( nodeVar0 ) );

	return mx_bjfinal( nodeVar4, nodeVar5, nodeVar6 );

}

fn mx_hash_vec3_1 ( x : i32, y : i32, z : i32 ) -> vec3<u32> {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = mx_hash_int_2( nodeVar2, nodeVar1, nodeVar0 );
	nodeVar4 = vec3<u32>( 0u, 0u, 0u );
	nodeVar4.x = ( nodeVar3 & 255u );
	nodeVar4.y = ( ( nodeVar3 >> 8u ) & 255u );
	nodeVar4.z = ( ( nodeVar3 >> 16u ) & 255u );

	return nodeVar4;

}

fn mx_select ( b : bool, t : f32, f : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : bool;
	var nodeVar3 : f32;

	nodeVar0 = f;
	nodeVar1 = t;
	nodeVar2 = b;

	return select( nodeVar0, nodeVar1, nodeVar2 );

}

fn mx_negate_if ( val : f32, b : bool ) -> f32 {

	var nodeVar0 : bool;
	var nodeVar1 : f32;
	var nodeVar2 : f32;

	nodeVar0 = b;
	nodeVar1 = val;

	return select( nodeVar1, ( - nodeVar1 ), nodeVar0 );

}

fn mx_gradient_float_1 ( hash : u32, x : f32, y : f32, z : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;
	nodeVar4 = ( nodeVar3 & 15u );
	nodeVar5 = mx_select( ( nodeVar4 < 8u ), nodeVar2, nodeVar1 );
	nodeVar6 = mx_select( ( nodeVar4 < 4u ), nodeVar1, mx_select( ( ( nodeVar4 == 12u ) || ( nodeVar4 == 14u ) ), nodeVar2, nodeVar0 ) );

	return ( mx_negate_if( nodeVar5, bool( ( nodeVar4 & 1u ) ) ) + mx_negate_if( nodeVar6, bool( ( nodeVar4 & 2u ) ) ) );

}

fn mx_gradient_vec3_1 ( hash : vec3<u32>, x : f32, y : f32, z : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;

	return vec3<f32>( mx_gradient_float_1( nodeVar3.x, nodeVar2, nodeVar1, nodeVar0 ), mx_gradient_float_1( nodeVar3.y, nodeVar2, nodeVar1, nodeVar0 ), mx_gradient_float_1( nodeVar3.z, nodeVar2, nodeVar1, nodeVar0 ) );

}

fn mx_trilerp_1 ( v0 : vec3<f32>, v1 : vec3<f32>, v2 : vec3<f32>, v3 : vec3<f32>, v4 : vec3<f32>, v5 : vec3<f32>, v6 : vec3<f32>, v7 : vec3<f32>, s : f32, t : f32, r : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<f32>;
	var nodeVar4 : vec3<f32>;
	var nodeVar5 : vec3<f32>;
	var nodeVar6 : vec3<f32>;
	var nodeVar7 : vec3<f32>;
	var nodeVar8 : vec3<f32>;
	var nodeVar9 : vec3<f32>;
	var nodeVar10 : vec3<f32>;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : f32;

	nodeVar0 = r;
	nodeVar1 = t;
	nodeVar2 = s;
	nodeVar3 = v7;
	nodeVar4 = v6;
	nodeVar5 = v5;
	nodeVar6 = v4;
	nodeVar7 = v3;
	nodeVar8 = v2;
	nodeVar9 = v1;
	nodeVar10 = v0;
	nodeVar11 = ( 1.0 - nodeVar2 );
	nodeVar12 = ( 1.0 - nodeVar1 );
	nodeVar13 = ( 1.0 - nodeVar0 );

	return ( ( vec3<f32>( nodeVar13 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar10 * vec3<f32>( nodeVar11 ) ) + ( nodeVar9 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar8 * vec3<f32>( nodeVar11 ) ) + ( nodeVar7 * vec3<f32>( nodeVar2 ) ) ) ) ) ) + ( vec3<f32>( nodeVar0 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar6 * vec3<f32>( nodeVar11 ) ) + ( nodeVar5 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar4 * vec3<f32>( nodeVar11 ) ) + ( nodeVar3 * vec3<f32>( nodeVar2 ) ) ) ) ) ) );

}

fn mx_gradient_scale3d_1 ( v : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;

	nodeVar0 = v;

	return ( vec3<f32>( 0.982 ) * nodeVar0 );

}

fn mx_perlin_noise_vec3_1 ( p : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : i32;
	var nodeVar4 : f32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;
	var nodeVar7 : f32;
	var nodeVar8 : f32;
	var nodeVar9 : f32;
	var nodeVar10 : f32;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : vec3<f32>;

	nodeVar0 = p;
	nodeVar1 = 0;
	nodeVar2 = 0;
	nodeVar3 = 0;
	nodeVar4 = nodeVar0.x;
	nodeVar1 = mx_floor( nodeVar4 );
	nodeVar5 = ( nodeVar4 - f32( nodeVar1 ) );
	nodeVar6 = nodeVar0.y;
	nodeVar2 = mx_floor( nodeVar6 );
	nodeVar7 = ( nodeVar6 - f32( nodeVar2 ) );
	nodeVar8 = nodeVar0.z;
	nodeVar3 = mx_floor( nodeVar8 );
	nodeVar9 = ( nodeVar8 - f32( nodeVar3 ) );
	nodeVar10 = mx_fade( nodeVar5 );
	nodeVar11 = mx_fade( nodeVar7 );
	nodeVar12 = mx_fade( nodeVar9 );
	nodeVar13 = mx_trilerp_1( mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, nodeVar2, nodeVar3 ), nodeVar5, nodeVar7, nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), nodeVar2, nodeVar3 ), ( nodeVar5 - 1.0 ), nodeVar7, nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, ( nodeVar2 + 1 ), nodeVar3 ), nodeVar5, ( nodeVar7 - 1.0 ), nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), nodeVar3 ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), nodeVar9 ), mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, nodeVar2, ( nodeVar3 + 1 ) ), nodeVar5, nodeVar7, ( nodeVar9 - 1.0 ) ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), nodeVar2, ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), nodeVar7, ( nodeVar9 - 1.0 ) ), mx_gradient_vec3_1( mx_hash_vec3_1( nodeVar1, ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), nodeVar5, ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), mx_gradient_vec3_1( mx_hash_vec3_1( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), nodeVar10, nodeVar11, nodeVar12 );

	return mx_gradient_scale3d_1( nodeVar13 );

}

fn getVolumeTransmissionRay ( n : vec3<f32>, v : vec3<f32>, thickness : f32, ior : f32, modelMatrix : mat4x4<f32> ) -> vec3<f32> {

	


	return ( normalize( refract( ( - v ), normalize( n ), ( 1.0 / ior ) ) ) * ( vec3<f32>( thickness ) * vec3<f32>( length( modelMatrix[ 0u ].xyz ), length( modelMatrix[ 1u ].xyz ), length( modelMatrix[ 2u ].xyz ) ) ) );

}

fn applyIorToRoughness ( roughness : f32, ior : f32 ) -> f32 {

	


	return ( roughness * clamp( ( ( ior * 2.0 ) - 2.0 ), 0.0, 1.0 ) );

}

fn volumeAttenuation ( transmissionDistance : f32, attenuationColor : vec3<f32>, attenuationDistance : f32 ) -> vec3<f32> {

	


	if ( ( attenuationDistance != 0.0 ) ) {

		return exp( ( ( - ( ( - log( attenuationColor ) ) / vec3<f32>( attenuationDistance ) ) ) * vec3<f32>( transmissionDistance ) ) );

	}


	return vec3<f32>( 1.0, 1.0, 1.0 );

}

fn V_GGX_SmithCorrelated ( alpha : f32, dotNL : f32, dotNV : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = ( alpha * alpha );

	return ( 0.5 / max( ( ( dotNL * sqrt( ( nodeVar0 + ( ( 1.0 - nodeVar0 ) * ( dotNV * dotNV ) ) ) ) ) + ( dotNV * sqrt( ( nodeVar0 + ( ( 1.0 - nodeVar0 ) * ( dotNL * dotNL ) ) ) ) ) ), 0.000001 ) );

}

fn D_GGX ( alpha : f32, dotNH : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;

	nodeVar0 = ( alpha * alpha );
	nodeVar1 = ( 1.0 - ( ( dotNH * dotNH ) * ( 1.0 - nodeVar0 ) ) );

	return ( ( nodeVar0 / ( nodeVar1 * nodeVar1 ) ) * 0.3183098861837907 );

}

fn roughnessToMip ( roughness : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = 0.0;

	if ( ( roughness >= 0.8 ) ) {

		nodeVar0 = ( ( ( ( 1.0 - roughness ) * ( -1.0 - -2.0 ) ) / ( 1.0 - 0.8 ) ) + -2.0 );
		

	} else {


		if ( ( roughness >= 0.4 ) ) {

			nodeVar0 = ( ( ( ( 0.8 - roughness ) * ( 2.0 - -1.0 ) ) / ( 0.8 - 0.4 ) ) + -1.0 );
			

		} else {


			if ( ( roughness >= 0.305 ) ) {

				nodeVar0 = ( ( ( ( 0.4 - roughness ) * ( 3.0 - 2.0 ) ) / ( 0.4 - 0.305 ) ) + 2.0 );
				

			} else {


				if ( ( roughness >= 0.21 ) ) {

					nodeVar0 = ( ( ( ( 0.305 - roughness ) * ( 4.0 - 3.0 ) ) / ( 0.305 - 0.21 ) ) + 3.0 );
					

				} else {

					nodeVar0 = ( -2.0 * log2( ( 1.16 * roughness ) ) );
					

				}

				

			}

			

		}

		

	}


	return nodeVar0;

}

fn getFace ( direction : vec3<f32> ) -> f32 {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : f32;
	var nodeVar4 : f32;
	var nodeVar5 : f32;

	nodeVar0 = abs( direction );
	nodeVar1 = -1.0;

	if ( ( nodeVar0.x > nodeVar0.z ) ) {


		if ( ( nodeVar0.x > nodeVar0.y ) ) {


			if ( ( direction.x > 0.0 ) ) {

				nodeVar2 = 0.0;

			} else {

				nodeVar2 = 3.0;

			}

			nodeVar1 = nodeVar2;
			

		} else {


			if ( ( direction.y > 0.0 ) ) {

				nodeVar3 = 1.0;

			} else {

				nodeVar3 = 4.0;

			}

			nodeVar1 = nodeVar3;
			

		}

		

	} else {


		if ( ( nodeVar0.z > nodeVar0.y ) ) {


			if ( ( direction.z > 0.0 ) ) {

				nodeVar4 = 2.0;

			} else {

				nodeVar4 = 5.0;

			}

			nodeVar1 = nodeVar4;
			

		} else {


			if ( ( direction.y > 0.0 ) ) {

				nodeVar5 = 1.0;

			} else {

				nodeVar5 = 4.0;

			}

			nodeVar1 = nodeVar5;
			

		}

		

	}


	return nodeVar1;

}

fn getUV ( direction : vec3<f32>, face : f32 ) -> vec2<f32> {

	var nodeVar0 : vec2<f32>;

	nodeVar0 = vec2<f32>( 0.0, 0.0 );

	if ( ( face == 0.0 ) ) {

		nodeVar0 = ( vec2<f32>( direction.z, direction.y ) / vec2<f32>( abs( direction.x ) ) );
		

	} else {


		if ( ( face == 1.0 ) ) {

			nodeVar0 = ( vec2<f32>( ( - direction.x ), ( - direction.z ) ) / vec2<f32>( abs( direction.y ) ) );
			

		} else {


			if ( ( face == 2.0 ) ) {

				nodeVar0 = ( vec2<f32>( ( - direction.x ), direction.y ) / vec2<f32>( abs( direction.z ) ) );
				

			} else {


				if ( ( face == 3.0 ) ) {

					nodeVar0 = ( vec2<f32>( ( - direction.z ), direction.y ) / vec2<f32>( abs( direction.x ) ) );
					

				} else {


					if ( ( face == 4.0 ) ) {

						nodeVar0 = ( vec2<f32>( ( - direction.x ), direction.z ) / vec2<f32>( abs( direction.y ) ) );
						

					} else {

						nodeVar0 = ( vec2<f32>( direction.x, direction.y ) / vec2<f32>( abs( direction.z ) ) );
						

					}

					

				}

				

			}

			

		}

		

	}


	return ( vec2<f32>( 0.5 ) * ( nodeVar0 + vec2<f32>( 1.0 ) ) );

}



@fragment
fn main( @location( 0 ) v_normalViewGeometry : vec3<f32>,
	@location( 1 ) v_positionWorld : vec3<f32>,
	@location( 2 ) v_positionViewDirection : vec3<f32>,
	@builtin( front_facing ) isFront : bool ) -> OutputStruct {

	// flow
	// code

	DiffuseColor = vec4<f32>( object.nodeUniform0, 1.0 );
	DiffuseColor.w = ( DiffuseColor.w * object.nodeUniform1 );
	DiffuseColor.w = 1.0;
	Metalness = object.nodeUniform2;
	normalViewGeometry = normalize( v_normalViewGeometry );
	nodeVar0 = max( abs( dpdx( normalViewGeometry ) ), abs( - dpdy( normalViewGeometry ) ) );
	Roughness = min( ( max( object.nodeUniform3, 0.0525 ) + max( max( nodeVar0.x, nodeVar0.y ), nodeVar0.z ) ), 1.0 );
	IOR = object.nodeUniform6;
	nodeVar1 = ( ( IOR - 1.0 ) / ( IOR + 1.0 ) );
	SpecularColor = ( min( ( vec3<f32>( ( nodeVar1 * nodeVar1 ) ) * object.nodeUniform7 ), vec3<f32>( 1.0, 1.0, 1.0 ) ) * vec3<f32>( object.nodeUniform8 ) );
	SpecularColorBlended = mix( SpecularColor, DiffuseColor.xyz, Metalness );
	SpecularF90 = mix( object.nodeUniform8, 1.0, Metalness );
	DiffuseContribution = ( DiffuseColor.xyz * vec3<f32>( ( 1.0 - object.nodeUniform2 ) ) );
	Transmission = object.nodeUniform9;
	Thickness = object.nodeUniform10;
	AttenuationDistance = object.nodeUniform11;
	AttenuationColor = object.nodeUniform12;
	Dispersion = object.nodeUniform13;
	EmissiveColor = ( object.nodeUniform14 * vec3<f32>( object.nodeUniform15 ) );
	nodeVar2 = vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
	nodeVar3 = vec3<f32>( 0.0, 0.0, 0.0 );

	for ( var i : i32 = 0; i < 3; i ++ ) {

		normalView = normalize( ( ( normalViewGeometry * vec3<f32>( ( ( f32( isFront ) * 2.0 ) - 1.0 ) ) ) + ( ( ( mx_perlin_noise_vec3_1( ( ( v_positionWorld * vec3<f32>( object.nodeUniform19 ) ) + vec3<f32>( 0.0, ( render.nodeUniform20 * object.nodeUniform21 ), 0.0 ) ) ) * vec3<f32>( 1.0 ) ) + vec3<f32>( 0.0 ) ) * vec3<f32>( object.nodeUniform22 ) ) ) );
		normalWorld = normalize( ( vec4<f32>( normalView, 0.0 ) * render.cameraViewMatrix ).xyz );
		nodeVar4 = ( render.cameraPosition - v_positionWorld );
		nodeVar5 = normalize( nodeVar4 );
		nodeVar6 = ( ( IOR - 1.0 ) * ( Dispersion * 0.025 ) );
		nodeVar7 = getVolumeTransmissionRay( normalWorld, nodeVar5, Thickness, vec3<f32>( ( IOR - nodeVar6 ), IOR, ( IOR + nodeVar6 ) )[ i ], object.nodeUniform24 );
		nodeVar8 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( v_positionWorld + nodeVar7 ), 1.0 ) ) );
		nodeVar9 = ( nodeVar8.xy / vec2<f32>( nodeVar8.w ) );
		nodeVar9 = ( nodeVar9 + vec2<f32>( 1.0 ) );
		nodeVar9 = ( nodeVar9 / vec2<f32>( 2.0 ) );
		nodeVar9 = vec2<f32>( nodeVar9.x, ( 1.0 - nodeVar9.y ) );
		nodeVar10 = ( log2( object.nodeUniform26.x ) * applyIorToRoughness( Roughness, vec3<f32>( ( IOR - nodeVar6 ), IOR, ( IOR + nodeVar6 ) )[ i ] ) );
		nodeVar11 = vec4<f32>( ( vec2<f32>( 1.0 ) / vec2<f32>( textureDimensions( nodeUniform25, i32( nodeVar10 ) ) ) ), vec2<f32>( textureDimensions( nodeUniform25, i32( nodeVar10 ) ) ) );
		nodeVar12 = ( ( nodeVar9 * nodeVar11.zw ) + vec2<f32>( 0.5 ) );
		nodeVar13 = fract( nodeVar12 );
		nodeVar14 = ( ( 0.16666666666666666 * ( ( nodeVar13.x * ( ( nodeVar13.x * ( ( - nodeVar13.x ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar13.x * ( nodeVar13.x * ( ( 3.0 * nodeVar13.x ) - 6.0 ) ) ) + 4.0 ) ) );
		nodeVar15 = floor( nodeVar12 );
		nodeVar16 = ( -1.0 + ( ( 0.16666666666666666 * ( ( nodeVar13.x * ( nodeVar13.x * ( ( 3.0 * nodeVar13.x ) - 6.0 ) ) ) + 4.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar13.x * ( ( nodeVar13.x * ( ( - nodeVar13.x ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar13.x * ( nodeVar13.x * ( ( 3.0 * nodeVar13.x ) - 6.0 ) ) ) + 4.0 ) ) ) ) );
		nodeVar17 = ( -1.0 + ( ( 0.16666666666666666 * ( ( nodeVar13.y * ( nodeVar13.y * ( ( 3.0 * nodeVar13.y ) - 6.0 ) ) ) + 4.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar13.y * ( ( nodeVar13.y * ( ( - nodeVar13.y ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar13.y * ( nodeVar13.y * ( ( 3.0 * nodeVar13.y ) - 6.0 ) ) ) + 4.0 ) ) ) ) );
		nodeVar18 = floor( nodeVar10 );
		nodeVar19 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar15.x + nodeVar16 ), ( nodeVar15.y + nodeVar17 ) ) - vec2<f32>( 0.5 ) ) * nodeVar11.xy ), nodeVar18 );
		nodeVar20 = ( ( 0.16666666666666666 * ( ( nodeVar13.x * ( ( nodeVar13.x * ( ( -3.0 * nodeVar13.x ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar13.x, 3.0 ) ) );
		nodeVar21 = ( 1.0 + ( ( 0.16666666666666666 * pow( nodeVar13.x, 3.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar13.x * ( ( nodeVar13.x * ( ( -3.0 * nodeVar13.x ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar13.x, 3.0 ) ) ) ) );
		nodeVar22 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar15.x + nodeVar21 ), ( nodeVar15.y + nodeVar17 ) ) - vec2<f32>( 0.5 ) ) * nodeVar11.xy ), nodeVar18 );
		nodeVar23 = ( 1.0 + ( ( 0.16666666666666666 * pow( nodeVar13.y, 3.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar13.y * ( ( nodeVar13.y * ( ( -3.0 * nodeVar13.y ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar13.y, 3.0 ) ) ) ) );
		nodeVar24 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar15.x + nodeVar16 ), ( nodeVar15.y + nodeVar23 ) ) - vec2<f32>( 0.5 ) ) * nodeVar11.xy ), nodeVar18 );
		nodeVar25 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar15.x + nodeVar21 ), ( nodeVar15.y + nodeVar23 ) ) - vec2<f32>( 0.5 ) ) * nodeVar11.xy ), nodeVar18 );
		nodeVar26 = vec4<f32>( ( vec2<f32>( 1.0 ) / vec2<f32>( textureDimensions( nodeUniform25, i32( ( nodeVar10 + 1.0 ) ) ) ) ), vec2<f32>( textureDimensions( nodeUniform25, i32( ( nodeVar10 + 1.0 ) ) ) ) );
		nodeVar27 = ( ( nodeVar9 * nodeVar26.zw ) + vec2<f32>( 0.5 ) );
		nodeVar28 = fract( nodeVar27 );
		nodeVar29 = ( ( 0.16666666666666666 * ( ( nodeVar28.x * ( ( nodeVar28.x * ( ( - nodeVar28.x ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar28.x * ( nodeVar28.x * ( ( 3.0 * nodeVar28.x ) - 6.0 ) ) ) + 4.0 ) ) );
		nodeVar30 = floor( nodeVar27 );
		nodeVar31 = ( -1.0 + ( ( 0.16666666666666666 * ( ( nodeVar28.x * ( nodeVar28.x * ( ( 3.0 * nodeVar28.x ) - 6.0 ) ) ) + 4.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar28.x * ( ( nodeVar28.x * ( ( - nodeVar28.x ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar28.x * ( nodeVar28.x * ( ( 3.0 * nodeVar28.x ) - 6.0 ) ) ) + 4.0 ) ) ) ) );
		nodeVar32 = ( -1.0 + ( ( 0.16666666666666666 * ( ( nodeVar28.y * ( nodeVar28.y * ( ( 3.0 * nodeVar28.y ) - 6.0 ) ) ) + 4.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar28.y * ( ( nodeVar28.y * ( ( - nodeVar28.y ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar28.y * ( nodeVar28.y * ( ( 3.0 * nodeVar28.y ) - 6.0 ) ) ) + 4.0 ) ) ) ) );
		nodeVar33 = ceil( nodeVar10 );
		nodeVar34 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar30.x + nodeVar31 ), ( nodeVar30.y + nodeVar32 ) ) - vec2<f32>( 0.5 ) ) * nodeVar26.xy ), nodeVar33 );
		nodeVar35 = ( ( 0.16666666666666666 * ( ( nodeVar28.x * ( ( nodeVar28.x * ( ( -3.0 * nodeVar28.x ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar28.x, 3.0 ) ) );
		nodeVar36 = ( 1.0 + ( ( 0.16666666666666666 * pow( nodeVar28.x, 3.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar28.x * ( ( nodeVar28.x * ( ( -3.0 * nodeVar28.x ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar28.x, 3.0 ) ) ) ) );
		nodeVar37 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar30.x + nodeVar36 ), ( nodeVar30.y + nodeVar32 ) ) - vec2<f32>( 0.5 ) ) * nodeVar26.xy ), nodeVar33 );
		nodeVar38 = ( 1.0 + ( ( 0.16666666666666666 * pow( nodeVar28.y, 3.0 ) ) / ( ( 0.16666666666666666 * ( ( nodeVar28.y * ( ( nodeVar28.y * ( ( -3.0 * nodeVar28.y ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar28.y, 3.0 ) ) ) ) );
		nodeVar39 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar30.x + nodeVar31 ), ( nodeVar30.y + nodeVar38 ) ) - vec2<f32>( 0.5 ) ) * nodeVar26.xy ), nodeVar33 );
		nodeVar40 = textureSampleLevel( nodeUniform25, nodeUniform25_sampler, ( ( vec2<f32>( ( nodeVar30.x + nodeVar36 ), ( nodeVar30.y + nodeVar38 ) ) - vec2<f32>( 0.5 ) ) * nodeVar26.xy ), nodeVar33 );
		nodeVar41 = mix( ( ( vec4<f32>( ( ( 0.16666666666666666 * ( ( nodeVar13.y * ( ( nodeVar13.y * ( ( - nodeVar13.y ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar13.y * ( nodeVar13.y * ( ( 3.0 * nodeVar13.y ) - 6.0 ) ) ) + 4.0 ) ) ) ) * ( ( vec4<f32>( nodeVar14 ) * nodeVar19 ) + ( vec4<f32>( nodeVar20 ) * nodeVar22 ) ) ) + ( vec4<f32>( ( ( 0.16666666666666666 * ( ( nodeVar13.y * ( ( nodeVar13.y * ( ( -3.0 * nodeVar13.y ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar13.y, 3.0 ) ) ) ) * ( ( vec4<f32>( nodeVar14 ) * nodeVar24 ) + ( vec4<f32>( nodeVar20 ) * nodeVar25 ) ) ) ), ( ( vec4<f32>( ( ( 0.16666666666666666 * ( ( nodeVar28.y * ( ( nodeVar28.y * ( ( - nodeVar28.y ) + 3.0 ) ) - 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * ( ( nodeVar28.y * ( nodeVar28.y * ( ( 3.0 * nodeVar28.y ) - 6.0 ) ) ) + 4.0 ) ) ) ) * ( ( vec4<f32>( nodeVar29 ) * nodeVar34 ) + ( vec4<f32>( nodeVar35 ) * nodeVar37 ) ) ) + ( vec4<f32>( ( ( 0.16666666666666666 * ( ( nodeVar28.y * ( ( nodeVar28.y * ( ( -3.0 * nodeVar28.y ) + 3.0 ) ) + 3.0 ) ) + 1.0 ) ) + ( 0.16666666666666666 * pow( nodeVar28.y, 3.0 ) ) ) ) * ( ( vec4<f32>( nodeVar29 ) * nodeVar39 ) + ( vec4<f32>( nodeVar35 ) * nodeVar40 ) ) ) ), fract( nodeVar10 ) );
		nodeVar2[ i ] = nodeVar41[ i ];
		nodeVar2.w = ( nodeVar2.w + nodeVar41.w );
		nodeVar3[ i ] = ( DiffuseContribution[ i ] * volumeAttenuation( length( nodeVar7 ), AttenuationColor, AttenuationDistance )[ i ] );

	}

	nodeVar2.w = ( nodeVar2.w / 3.0 );
	nodeVar42 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( dot( normalWorld, nodeVar5 ), 0.0, 1.0 ) ) );
	nodeVar43 = vec4<f32>( ( ( vec3<f32>( 1.0 ) - ( ( SpecularColorBlended * vec3<f32>( nodeVar42.xy.x ) ) + vec3<f32>( ( SpecularF90 * nodeVar42.xy.y ) ) ) ) * ( nodeVar3 * nodeVar2.xyz ) ), ( 1.0 - ( ( 1.0 - nodeVar2.w ) * ( ( ( nodeVar3.x + nodeVar3.y ) + nodeVar3.z ) / 3.0 ) ) ) );
	nodeVar44 = mix( 1.0, nodeVar43.w, Transmission );
	nodeVar45 = ( DiffuseColor.w * nodeVar44 );
	DiffuseColor.w = nodeVar45;
	nodeVar46 = ( render.nodeUniform28 - render.nodeUniform29 );
	nodeVar47 = vec4<f32>( nodeVar46, 0.0 );
	nodeVar48 = ( render.cameraViewMatrix * nodeVar47 );
	nodeVar49 = normalize( nodeVar48.xyz );
	nodeVar50 = nodeVar49;
	nodeVar51 = dot( normalView, nodeVar50 );
	nodeVar52 = ( vec3<f32>( clamp( nodeVar51, 0.0, 1.0 ) ) * render.nodeUniform30 );
	nodeVar53 = nodeVar52;
	directDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar54 = ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) );
	nodeVar55 = ( nodeVar53 * nodeVar54 );
	nodeVar56 = ( directDiffuse + nodeVar55 );
	directDiffuse = nodeVar56;
	directSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	positionViewDirection = normalize( v_positionViewDirection );
	nodeVar57 = normalize( ( nodeVar50 + positionViewDirection ) );
	nodeVar58 = clamp( dot( positionViewDirection, nodeVar57 ), 0.0, 1.0 );
	nodeVar59 = exp2( ( ( ( nodeVar58 * -5.55473 ) - 6.98316 ) * nodeVar58 ) );
	nodeVar60 = ( Roughness * Roughness );
	nodeVar61 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) );
	nodeVar62 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( dot( normalView, nodeVar50 ), 0.0, 1.0 ) ) );
	nodeVar63 = ( SpecularColorBlended + ( ( vec3<f32>( 1.0 ) - SpecularColorBlended ) * vec3<f32>( 0.047619 ) ) );
	nodeVar64 = ( 1.0 - ( nodeVar61.xy.x + nodeVar61.xy.y ) );
	nodeVar65 = ( 1.0 - ( nodeVar62.xy.x + nodeVar62.xy.y ) );
	nodeVar66 = ( ( ( ( ( SpecularColorBlended * vec3<f32>( ( 1.0 - nodeVar59 ) ) ) + vec3<f32>( ( 1.0 * nodeVar59 ) ) ) * vec3<f32>( V_GGX_SmithCorrelated( nodeVar60, clamp( dot( normalView, nodeVar50 ), 0.0, 1.0 ), clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ) ) * vec3<f32>( D_GGX( nodeVar60, clamp( dot( normalView, nodeVar57 ), 0.0, 1.0 ) ) ) ) + ( ( ( ( ( ( SpecularColorBlended * vec3<f32>( nodeVar61.xy.x ) ) + vec3<f32>( ( 1.0 * nodeVar61.xy.y ) ) ) * ( ( SpecularColorBlended * vec3<f32>( nodeVar62.xy.x ) ) + vec3<f32>( ( 1.0 * nodeVar62.xy.y ) ) ) ) * nodeVar63 ) / ( ( vec3<f32>( 1.0 ) - ( ( vec3<f32>( ( nodeVar64 * nodeVar65 ) ) * nodeVar63 ) * nodeVar63 ) ) + vec3<f32>( 0.000001 ) ) ) * vec3<f32>( ( nodeVar64 * nodeVar65 ) ) ) );
	nodeVar67 = ( nodeVar53 * nodeVar66 );
	nodeVar68 = ( directSpecular + nodeVar67 );
	directSpecular = nodeVar68;
	irradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar69 = ( irradiance + render.nodeUniform31 );
	irradiance = nodeVar69;
	radiance = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar70 = clamp( roughnessToMip( Roughness ), -2.0, object.nodeUniform32 );
	nodeVar71 = floor( nodeVar70 );
	nodeVar72 = nodeVar71;
	nodeVar73 = normalize( ( render.cameraWorldMatrix * vec4<f32>( normalize( mix( reflect( ( - positionViewDirection ), normalView ), normalView, ( ( ( Roughness * Roughness ) * Roughness ) * Roughness ) ) ), 0.0 ) ).xyz );
	nodeVar74 = getFace( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( nodeVar73.x, ( - nodeVar73.y ), nodeVar73.z ), 1.0 ) ).xyz );
	nodeVar75 = max( ( 4.0 - nodeVar72 ), 0.0 );
	nodeVar72 = max( nodeVar72, 4.0 );
	nodeVar76 = exp2( nodeVar72 );
	nodeVar77 = ( ( getUV( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( nodeVar73.x, ( - nodeVar73.y ), nodeVar73.z ), 1.0 ) ).xyz, nodeVar74 ) * vec2<f32>( ( nodeVar76 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

	if ( ( nodeVar74 > 2.0 ) ) {

		nodeVar77.y = ( nodeVar77.y + nodeVar76 );
		nodeVar74 = ( nodeVar74 - 3.0 );
		

	}

	nodeVar77.x = ( nodeVar77.x + ( nodeVar74 * nodeVar76 ) );
	nodeVar77.x = ( nodeVar77.x + ( nodeVar75 * ( 3.0 * 16.0 ) ) );
	nodeVar77.y = ( nodeVar77.y + ( 4.0 * ( exp2( object.nodeUniform32 ) - nodeVar76 ) ) );
	nodeVar77.x = ( nodeVar77.x * object.nodeUniform35 );
	nodeVar77.y = ( nodeVar77.y * object.nodeUniform36 );
	nodeVar78 = textureSampleGrad( nodeUniform37, nodeUniform37_sampler, nodeVar77, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
	nodeVar79 = nodeVar78.xyz;
	nodeVar80 = fract( nodeVar70 );

	if ( ( nodeVar80 != 0.0 ) ) {

		nodeVar81 = ( nodeVar71 + 1.0 );
		nodeVar82 = getFace( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( nodeVar73.x, ( - nodeVar73.y ), nodeVar73.z ), 1.0 ) ).xyz );
		nodeVar83 = max( ( 4.0 - nodeVar81 ), 0.0 );
		nodeVar81 = max( nodeVar81, 4.0 );
		nodeVar84 = exp2( nodeVar81 );
		nodeVar85 = ( ( getUV( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( nodeVar73.x, ( - nodeVar73.y ), nodeVar73.z ), 1.0 ) ).xyz, nodeVar82 ) * vec2<f32>( ( nodeVar84 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

		if ( ( nodeVar82 > 2.0 ) ) {

			nodeVar85.y = ( nodeVar85.y + nodeVar84 );
			nodeVar82 = ( nodeVar82 - 3.0 );
			

		}

		nodeVar85.x = ( nodeVar85.x + ( nodeVar82 * nodeVar84 ) );
		nodeVar85.x = ( nodeVar85.x + ( nodeVar83 * ( 3.0 * 16.0 ) ) );
		nodeVar85.y = ( nodeVar85.y + ( 4.0 * ( exp2( object.nodeUniform32 ) - nodeVar84 ) ) );
		nodeVar85.x = ( nodeVar85.x * object.nodeUniform35 );
		nodeVar85.y = ( nodeVar85.y * object.nodeUniform36 );
		nodeVar86 = textureSampleGrad( nodeUniform37, nodeUniform37_sampler, nodeVar85, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
		nodeVar87 = nodeVar86.xyz;
		nodeVar79 = mix( nodeVar79, nodeVar87, nodeVar80 );
		

	}

	nodeVar88 = ( radiance + ( nodeVar79 * vec3<f32>( object.nodeUniform38 ) ) );
	radiance = nodeVar88;
	iblIrradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar89 = clamp( roughnessToMip( 1.0 ), -2.0, object.nodeUniform32 );
	nodeVar90 = floor( nodeVar89 );
	nodeVar91 = nodeVar90;
	nodeVar92 = getFace( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz );
	nodeVar93 = max( ( 4.0 - nodeVar91 ), 0.0 );
	nodeVar91 = max( nodeVar91, 4.0 );
	nodeVar94 = exp2( nodeVar91 );
	nodeVar95 = ( ( getUV( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz, nodeVar92 ) * vec2<f32>( ( nodeVar94 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

	if ( ( nodeVar92 > 2.0 ) ) {

		nodeVar95.y = ( nodeVar95.y + nodeVar94 );
		nodeVar92 = ( nodeVar92 - 3.0 );
		

	}

	nodeVar95.x = ( nodeVar95.x + ( nodeVar92 * nodeVar94 ) );
	nodeVar95.x = ( nodeVar95.x + ( nodeVar93 * ( 3.0 * 16.0 ) ) );
	nodeVar95.y = ( nodeVar95.y + ( 4.0 * ( exp2( object.nodeUniform32 ) - nodeVar94 ) ) );
	nodeVar95.x = ( nodeVar95.x * object.nodeUniform35 );
	nodeVar95.y = ( nodeVar95.y * object.nodeUniform36 );
	nodeVar96 = textureSampleGrad( nodeUniform37, nodeUniform37_sampler, nodeVar95, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
	nodeVar97 = nodeVar96.xyz;
	nodeVar98 = fract( nodeVar89 );

	if ( ( nodeVar98 != 0.0 ) ) {

		nodeVar99 = ( nodeVar90 + 1.0 );
		nodeVar100 = getFace( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz );
		nodeVar101 = max( ( 4.0 - nodeVar99 ), 0.0 );
		nodeVar99 = max( nodeVar99, 4.0 );
		nodeVar102 = exp2( nodeVar99 );
		nodeVar103 = ( ( getUV( ( object.nodeUniform33 * vec4<f32>( vec3<f32>( normalWorld.x, ( - normalWorld.y ), normalWorld.z ), 1.0 ) ).xyz, nodeVar100 ) * vec2<f32>( ( nodeVar102 - 2.0 ) ) ) + vec2<f32>( 1.0 ) );

		if ( ( nodeVar100 > 2.0 ) ) {

			nodeVar103.y = ( nodeVar103.y + nodeVar102 );
			nodeVar100 = ( nodeVar100 - 3.0 );
			

		}

		nodeVar103.x = ( nodeVar103.x + ( nodeVar100 * nodeVar102 ) );
		nodeVar103.x = ( nodeVar103.x + ( nodeVar101 * ( 3.0 * 16.0 ) ) );
		nodeVar103.y = ( nodeVar103.y + ( 4.0 * ( exp2( object.nodeUniform32 ) - nodeVar102 ) ) );
		nodeVar103.x = ( nodeVar103.x * object.nodeUniform35 );
		nodeVar103.y = ( nodeVar103.y * object.nodeUniform36 );
		nodeVar104 = textureSampleGrad( nodeUniform37, nodeUniform37_sampler, nodeVar103, vec2<f32>( 0.0, 0.0 ), vec2<f32>( 0.0, 0.0 ) );
		nodeVar105 = nodeVar104.xyz;
		nodeVar97 = mix( nodeVar97, nodeVar105, nodeVar98 );
		

	}

	nodeVar106 = ( iblIrradiance + ( ( nodeVar97 * vec3<f32>( 3.141592653589793 ) ) * vec3<f32>( object.nodeUniform38 ) ) );
	iblIrradiance = nodeVar106;
	nodeVar107 = ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) );
	nodeVar108 = ( irradiance * nodeVar107 );
	nodeVar109 = nodeVar108;
	indirectDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar110 = ( indirectDiffuse + nodeVar109 );
	indirectDiffuse = nodeVar110;
	singleScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	singleScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar111 = dot( normalView, positionViewDirection );
	nodeVar112 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( nodeVar111, 0.0, 1.0 ) ) );
	nodeVar113 = ( SpecularColor * vec3<f32>( nodeVar112.xy.x ) );
	nodeVar114 = ( SpecularF90 * nodeVar112.xy.y );
	nodeVar115 = ( nodeVar113 + vec3<f32>( nodeVar114 ) );
	nodeVar116 = ( singleScatteringDielectric + nodeVar115 );
	singleScatteringDielectric = nodeVar116;
	nodeVar117 = ( vec3<f32>( 1.0 ) - SpecularColor );
	nodeVar118 = nodeVar117;
	nodeVar119 = ( nodeVar118 * vec3<f32>( 0.047619 ) );
	nodeVar120 = ( SpecularColor + nodeVar119 );
	nodeVar121 = ( nodeVar115 * nodeVar120 );
	nodeVar122 = ( nodeVar112.xy.x + nodeVar112.xy.y );
	nodeVar123 = ( 1.0 - nodeVar122 );
	nodeVar124 = nodeVar123;
	nodeVar125 = ( vec3<f32>( nodeVar124 ) * nodeVar120 );
	nodeVar126 = ( vec3<f32>( 1.0 ) - nodeVar125 );
	nodeVar127 = nodeVar126;
	nodeVar128 = ( nodeVar121 / nodeVar127 );
	nodeVar129 = ( nodeVar128 * vec3<f32>( nodeVar124 ) );
	nodeVar130 = ( multiScatteringDielectric + nodeVar129 );
	multiScatteringDielectric = nodeVar130;
	nodeVar131 = dot( normalView, positionViewDirection );
	nodeVar132 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( nodeVar131, 0.0, 1.0 ) ) );
	nodeVar133 = ( DiffuseColor.xyz * vec3<f32>( nodeVar132.xy.x ) );
	nodeVar134 = ( SpecularF90 * nodeVar132.xy.y );
	nodeVar135 = ( nodeVar133 + vec3<f32>( nodeVar134 ) );
	nodeVar136 = ( singleScatteringMetallic + nodeVar135 );
	singleScatteringMetallic = nodeVar136;
	nodeVar137 = ( vec3<f32>( 1.0 ) - DiffuseColor.xyz );
	nodeVar138 = nodeVar137;
	nodeVar139 = ( nodeVar138 * vec3<f32>( 0.047619 ) );
	nodeVar140 = ( DiffuseColor.xyz + nodeVar139 );
	nodeVar141 = ( nodeVar135 * nodeVar140 );
	nodeVar142 = ( nodeVar132.xy.x + nodeVar132.xy.y );
	nodeVar143 = ( 1.0 - nodeVar142 );
	nodeVar144 = nodeVar143;
	nodeVar145 = ( vec3<f32>( nodeVar144 ) * nodeVar140 );
	nodeVar146 = ( vec3<f32>( 1.0 ) - nodeVar145 );
	nodeVar147 = nodeVar146;
	nodeVar148 = ( nodeVar141 / nodeVar147 );
	nodeVar149 = ( nodeVar148 * vec3<f32>( nodeVar144 ) );
	nodeVar150 = ( multiScatteringMetallic + nodeVar149 );
	multiScatteringMetallic = nodeVar150;
	nodeVar151 = mix( singleScatteringDielectric, singleScatteringMetallic, Metalness );
	nodeVar152 = ( radiance * nodeVar151 );
	nodeVar153 = mix( multiScatteringDielectric, multiScatteringMetallic, Metalness );
	nodeVar154 = ( iblIrradiance * vec3<f32>( 0.3183098861837907 ) );
	nodeVar155 = ( nodeVar153 * nodeVar154 );
	nodeVar156 = ( nodeVar152 + nodeVar155 );
	nodeVar157 = nodeVar156;
	nodeVar158 = ( singleScatteringDielectric + multiScatteringDielectric );
	nodeVar159 = ( vec3<f32>( 1.0 ) - nodeVar158 );
	nodeVar160 = nodeVar159;
	nodeVar161 = ( DiffuseContribution * nodeVar160 );
	nodeVar162 = ( nodeVar161 * nodeVar154 );
	nodeVar163 = nodeVar162;
	indirectSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	nodeVar164 = ( indirectSpecular + nodeVar157 );
	indirectSpecular = nodeVar164;
	nodeVar165 = ( indirectDiffuse + nodeVar163 );
	indirectDiffuse = nodeVar165;
	ambientOcclusion = 1.0;
	nodeVar166 = ( indirectDiffuse * vec3<f32>( ambientOcclusion ) );
	indirectDiffuse = nodeVar166;
	nodeVar167 = dot( normalView, positionViewDirection );
	nodeVar168 = ( clamp( nodeVar167, 0.0, 1.0 ) + ambientOcclusion );
	nodeVar169 = ( Roughness * -16.0 );
	nodeVar170 = ( 1.0 - nodeVar169 );
	nodeVar171 = nodeVar170;
	nodeVar172 = ( - nodeVar171 );
	nodeVar173 = exp2( nodeVar172 );
	nodeVar174 = pow( nodeVar168, nodeVar173 );
	nodeVar175 = ( 1.0 - nodeVar174 );
	nodeVar176 = nodeVar175;
	nodeVar177 = ( ambientOcclusion - nodeVar176 );
	nodeVar178 = ( indirectSpecular * vec3<f32>( clamp( nodeVar177, 0.0, 1.0 ) ) );
	indirectSpecular = nodeVar178;
	nodeVar179 = ( directDiffuse + indirectDiffuse );
	nodeVar180 = mix( vec4<f32>( nodeVar179, 1.0 ), nodeVar43, Transmission );
	totalDiffuse = nodeVar180.xyz;
	nodeVar181 = ( directSpecular + indirectSpecular );
	totalSpecular = nodeVar181;
	nodeVar182 = ( totalDiffuse + totalSpecular );
	outgoingLight = nodeVar182;
	nodeVar183 = max( vec4<f32>( ( outgoingLight + EmissiveColor ), DiffuseColor.w ), vec4<f32>( 0.0 ) );
	Output = nodeVar183;

	// result

	output.color = nodeVar183;

	return output;

}
